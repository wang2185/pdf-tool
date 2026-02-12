const Tesseract = require('tesseract.js');
const { PDFDocument } = require('pdf-lib');
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { execFile } = require('child_process');

const outputDir = path.join(__dirname, '..', 'output');

// 렌더링 결과 캐시 (동일 파일+페이지 반복 요청 시 재파싱 방지)
const _renderCache = new Map();
const RENDER_CACHE_MAX = 20; // 최대 캐시 항목 수

/**
 * node-canvas 기반 CanvasFactory (pdfjs-dist에서 이미지 렌더링용)
 * 생성되는 모든 캔버스의 ctx에 drawImage 호환성 패치를 적용
 */
class NodeCanvasFactory {
  create(width, height) {
    const { createCanvas } = require('canvas');
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    patchCanvasContext(context);
    return { canvas, context };
  }
  reset(canvasAndContext, width, height) {
    canvasAndContext.canvas.width = width;
    canvasAndContext.canvas.height = height;
  }
  destroy(canvasAndContext) {
    canvasAndContext.canvas.width = 0;
    canvasAndContext.canvas.height = 0;
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }
}

/**
 * node-canvas의 drawImage를 패치하여 pdfjs-dist 호환성 확보
 * node-canvas는 ImageData를 drawImage에 전달할 수 없으므로
 * Canvas로 변환하여 전달하는 래퍼를 씌운다.
 */
function patchCanvasContext(ctx) {
  const { createCanvas, Image } = require('canvas');
  const origDrawImage = ctx.drawImage.bind(ctx);

  ctx.drawImage = function(image, ...args) {
    // null/undefined 방어
    if (!image) return;

    // 먼저 원래 drawImage 시도
    try {
      return origDrawImage(image, ...args);
    } catch (e) {
      // 실패 시 변환 후 재시도

      // ImageData-like 객체 (data, width, height 속성 보유)
      if (image.data && image.width && image.height) {
        try {
          const tmpCanvas = createCanvas(image.width, image.height);
          const tmpCtx = tmpCanvas.getContext('2d');
          const imgData = tmpCtx.createImageData(image.width, image.height);
          imgData.data.set(image.data);
          tmpCtx.putImageData(imgData, 0, 0);
          return origDrawImage(tmpCanvas, ...args);
        } catch {
          // ImageData 변환도 실패 시 빈 캔버스라도 전달
          try {
            const fallback = createCanvas(image.width || 1, image.height || 1);
            return origDrawImage(fallback, ...args);
          } catch {
            return;
          }
        }
      }

      // toBuffer를 지원하는 Canvas-like 객체
      if (typeof image.toBuffer === 'function') {
        try {
          const buf = image.toBuffer('image/png');
          const img = new Image();
          img.src = buf;
          return origDrawImage(img, ...args);
        } catch {
          return;
        }
      }

      // width/height만 있는 경우 빈 캔버스로 대체
      if (image.width && image.height) {
        try {
          const fallback = createCanvas(image.width, image.height);
          return origDrawImage(fallback, ...args);
        } catch {
          return;
        }
      }

      // 변환 불가 - 무시 (렌더링 중단 방지)
      return;
    }
  };

  return ctx;
}

/**
 * PDF 페이지를 이미지 버퍼로 변환
 * @param {string} pdfPath - PDF 파일 경로
 * @param {number} pageNum - 페이지 번호 (1-indexed)
 * @param {number} scale - 렌더링 스케일 (기본 2.0)
 * @param {boolean} ocrMode - true이면 Ghostscript 300 DPI 우선 시도
 */
async function renderPageToImage(pdfPath, pageNum, scale = 2.0, ocrMode = false) {
  // 캐시 확인
  const cacheKey = `${pdfPath}:${pageNum}:${scale}:${ocrMode}`;
  if (_renderCache.has(cacheKey)) {
    return _renderCache.get(cacheKey);
  }

  let result;

  // OCR 모드: Ghostscript 300 DPI 우선 시도
  if (ocrMode) {
    try {
      result = await renderPageWithGhostscript(pdfPath, pageNum, 300);
      console.log(`[renderPageToImage] GS 300 DPI 성공 (page ${pageNum})`);
    } catch (gsErr) {
      console.warn(`[renderPageToImage] GS 300 DPI 실패 (page ${pageNum}): ${gsErr.message}`);
    }
  }

  // 1차: pdfjs-dist + node-canvas
  if (!result) {
    try {
      result = await renderPageWithPdfjs(pdfPath, pageNum, scale);
      console.log(`[renderPageToImage] pdfjs-dist 성공 (page ${pageNum})`);
    } catch (pdfjsErr) {
      console.warn(`[renderPageToImage] pdfjs-dist 실패 (page ${pageNum}): ${pdfjsErr.message}`);
    }
  }

  // 2차: PDF에서 임베디드 이미지 직접 추출 (스캔본 PDF용)
  if (!result) {
    try {
      const buf = await extractEmbeddedImage(pdfPath, pageNum);
      if (buf) {
        result = buf;
        console.log(`[renderPageToImage] 임베디드 이미지 추출 성공 (page ${pageNum})`);
      }
    } catch (extractErr) {
      console.warn(`[renderPageToImage] 임베디드 이미지 추출 실패 (page ${pageNum}): ${extractErr.message}`);
    }
  }

  // 3차: Ghostscript 직접 호출 (ocrMode가 아닐 때도 폴백으로 시도)
  if (!result) {
    try {
      const dpi = Math.round(72 * scale);
      result = await renderPageWithGhostscript(pdfPath, pageNum, dpi);
      console.log(`[renderPageToImage] GS 폴백 ${dpi} DPI 성공 (page ${pageNum})`);
    } catch (gsErr) {
      console.warn(`[renderPageToImage] GS 폴백 실패 (page ${pageNum}): ${gsErr.message}`);
      throw new Error(`PDF 페이지 렌더링 불가 (page ${pageNum}): 모든 방법 실패`);
    }
  }

  // 캐시 저장
  if (result) {
    if (_renderCache.size >= RENDER_CACHE_MAX) {
      // 가장 오래된 항목 제거
      const firstKey = _renderCache.keys().next().value;
      _renderCache.delete(firstKey);
    }
    _renderCache.set(cacheKey, result);
  }

  return result;
}

/**
 * pdfjs-dist + node-canvas 렌더링
 */
async function renderPageWithPdfjs(pdfPath, pageNum, scale) {
  const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = require('canvas');

  const canvasFactory = new NodeCanvasFactory();
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const doc = await pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
    canvasFactory
  }).promise;
  const page = await doc.getPage(pageNum);
  const viewport = page.getViewport({ scale });

  const canvas = createCanvas(viewport.width, viewport.height);
  const ctx = canvas.getContext('2d');

  // node-canvas drawImage 패치 (pdfjs-dist 호환성)
  patchCanvasContext(ctx);

  await page.render({ canvasContext: ctx, viewport }).promise;
  await doc.destroy();

  const pngBuf = canvas.toBuffer('image/png');

  // 렌더링 결과가 완전히 빈 이미지인지 확인 (모든 drawImage 실패 시)
  // 빈 이미지면 폴백 트리거를 위해 에러 발생
  const stats = await sharp(pngBuf).stats();
  const isBlank = stats.channels.every(c => c.min === 255 && c.max === 255);
  if (isBlank) {
    throw new Error('pdfjs-dist 렌더링 결과가 빈 이미지입니다 (drawImage 호환성 문제)');
  }

  return pngBuf;
}

/**
 * PDF 바이너리에서 모든 이미지 스트림을 binary-safe하게 추출
 * JPEG, FlateDecode+DCTDecode, CCITTFaxDecode 형식 지원
 * (latin1 문자열 regex 방식은 바이너리 데이터를 손상시키므로 Buffer 직접 스캔)
 */
function findImageStreams(buf) {
  const images = [];
  const streamWord = Buffer.from('stream');

  let pos = 0;
  while (pos < buf.length - 20) {
    const idx = buf.indexOf(streamWord, pos);
    if (idx === -1) break;

    // stream 바로 뒤가 \r\n 또는 \n인지 확인
    let dataStart;
    if (buf[idx + 6] === 0x0D && buf[idx + 7] === 0x0A) {
      dataStart = idx + 8;
    } else if (buf[idx + 6] === 0x0A) {
      dataStart = idx + 7;
    } else {
      pos = idx + 6;
      continue;
    }

    // 뒤로 최대 5000바이트 검색하여 오브젝트 딕셔너리 파싱
    const searchBack = Math.min(idx, 5000);
    const dictRegion = buf.slice(idx - searchBack, idx).toString('latin1');

    // /Width 가 있어야 이미지 오브젝트
    if (!/\/Width\s+\d+/.test(dictRegion)) {
      pos = dataStart;
      continue;
    }

    const width = parseInt((dictRegion.match(/\/Width\s+(\d+)/) || [])[1]) || 0;
    const height = parseInt((dictRegion.match(/\/Height\s+(\d+)/) || [])[1]) || 0;
    const bpc = parseInt((dictRegion.match(/\/BitsPerComponent\s+(\d+)/) || [])[1]) || 0;
    const isImageMask = /\/ImageMask\s+true/i.test(dictRegion);
    const columns = parseInt((dictRegion.match(/\/Columns\s+(\d+)/) || [])[1]) || width;
    const kValue = parseInt((dictRegion.match(/\/K\s+(-?\d+)/) || [])[1]) || 0;

    // 필터 파싱 (배열 또는 단일)
    let filters = [];
    const filterArrayMatch = dictRegion.match(/\/Filter\s*\[\s*((?:\/\w+[\s]*)+)\]/);
    if (filterArrayMatch) {
      const filterNames = filterArrayMatch[1].match(/\/(\w+)/g);
      if (filterNames) filters = filterNames.map(f => f.substring(1));
    } else {
      const filterSingle = dictRegion.match(/\/Filter\s*\/(\w+)/);
      if (filterSingle) filters = [filterSingle[1]];
    }

    // /Length 파싱 (간접 참조 감지)
    let streamLength = 0;
    const lengthMatch = dictRegion.match(/\/Length\s+(\d+)/);
    if (lengthMatch) {
      const val = parseInt(lengthMatch[1]);
      const isIndirect = new RegExp(`\\/Length\\s+${val}\\s+0\\s+R`).test(dictRegion);
      if (!isIndirect && val > 0) {
        streamLength = val;
      }
    }

    // Length를 못 구했으면 endstream 마커로 추정
    if (streamLength === 0) {
      const end1 = buf.indexOf(Buffer.from('\nendstream'), dataStart);
      const end2 = buf.indexOf(Buffer.from('\r\nendstream'), dataStart);
      let endPos = -1;
      if (end1 !== -1 && end2 !== -1) endPos = Math.min(end1, end2);
      else if (end1 !== -1) endPos = end1;
      else if (end2 !== -1) endPos = end2;
      if (endPos > dataStart) streamLength = endPos - dataStart;
    }

    if (width > 0 && height > 0 && streamLength > 0 && dataStart + streamLength <= buf.length) {
      images.push({
        width, height, bpc, filters, isImageMask, columns, kValue,
        data: buf.slice(dataStart, dataStart + streamLength),
        length: streamLength
      });
    }

    pos = dataStart + Math.max(streamLength, 1);
  }

  return images;
}

/**
 * CCITT Group 4 원시 데이터를 TIFF 컨테이너로 감싸기
 * sharp(libvips/libtiff)로 읽을 수 있도록 함
 */
function wrapCCITTinTIFF(ccittData, width, height) {
  const numTags = 10;
  const headerSize = 8;
  const ifdSize = 2 + (numTags * 12) + 4;
  const dataOffset = headerSize + ifdSize;
  const totalSize = dataOffset + ccittData.length;

  const tiff = Buffer.alloc(totalSize);
  let off = 0;

  // TIFF 헤더
  tiff[off++] = 0x49; tiff[off++] = 0x49; // Little endian (II)
  tiff.writeUInt16LE(42, off); off += 2;    // TIFF 매직 넘버
  tiff.writeUInt32LE(headerSize, off); off += 4; // IFD 오프셋

  // IFD 엔트리 수
  tiff.writeUInt16LE(numTags, off); off += 2;

  const writeShort = (tag, value) => {
    tiff.writeUInt16LE(tag, off); off += 2;
    tiff.writeUInt16LE(3, off); off += 2;
    tiff.writeUInt32LE(1, off); off += 4;
    tiff.writeUInt16LE(value, off); off += 2;
    tiff.writeUInt16LE(0, off); off += 2;
  };
  const writeLong = (tag, value) => {
    tiff.writeUInt16LE(tag, off); off += 2;
    tiff.writeUInt16LE(4, off); off += 2;
    tiff.writeUInt32LE(1, off); off += 4;
    tiff.writeUInt32LE(value, off); off += 4;
  };

  // IFD 태그 (태그 번호 오름차순 필수)
  writeLong(256, width);              // ImageWidth
  writeLong(257, height);             // ImageLength
  writeShort(258, 1);                 // BitsPerSample = 1
  writeShort(259, 4);                 // Compression = CCITT Group 4
  writeShort(262, 0);                 // PhotometricInterpretation = WhiteIsZero
  writeLong(273, dataOffset);         // StripOffsets
  writeShort(277, 1);                 // SamplesPerPixel = 1
  writeLong(278, height);             // RowsPerStrip = 전체 높이
  writeLong(279, ccittData.length);   // StripByteCounts
  writeLong(293, 0);                  // T6Options = 0

  // 다음 IFD 없음
  tiff.writeUInt32LE(0, off); off += 4;

  // CCITT 데이터 복사
  ccittData.copy(tiff, dataOffset);

  return tiff;
}

/**
 * 이미지 스트림을 페이지 그룹으로 분류
 * MRC PDF: 배경 JPEG가 나타나면 새 페이지 시작, 이후 CCITT 마스크들이 해당 페이지에 속함
 * 비MRC PDF: 큰 이미지 순서대로 페이지 할당
 */
function groupImagesByPage(imageStreams) {
  const pages = [];
  let currentPage = null;

  // 최소 크기 기준 (작은 장식 요소 제외)
  const MIN_AREA = 100000; // 100K 픽셀 이상만 주요 이미지로 간주

  for (const img of imageStreams) {
    const area = img.width * img.height;
    const isCCITT = img.filters.includes('CCITTFaxDecode');
    const isLarge = area >= MIN_AREA;

    // 배경 이미지 (비-CCITT, 큰 이미지) = 새 페이지 시작
    if (!isCCITT && isLarge && img.data.length > 100) {
      currentPage = { background: img, masks: [] };
      pages.push(currentPage);
    }
    // CCITT 마스크 (큰 것만) = 현재 페이지에 추가
    else if (isCCITT && isLarge) {
      if (!currentPage) {
        // 배경 없이 마스크만 있는 경우
        currentPage = { background: null, masks: [] };
        pages.push(currentPage);
      }
      currentPage.masks.push(img);
    }
    // 작은 이미지는 무시 (장식 요소, 작은 마크 등)
  }

  return pages;
}

/**
 * JPEG 이미지 데이터를 디코딩 (FlateDecode 등 처리)
 */
function decodeImageData(img) {
  let imgData = img.data;

  if (img.filters.includes('FlateDecode')) {
    try {
      const zlib = require('zlib');
      imgData = zlib.inflateSync(imgData);
    } catch (e) {
      console.warn(`[decodeImageData] FlateDecode 실패: ${e.message}`);
    }
  }

  return imgData;
}

/**
 * 손상된 PDF에서 임베디드 이미지를 직접 추출 (binary-safe)
 * MRC PDF: CCITT 텍스트 마스크를 JPEG 배경 위에 합성하여 완전한 이미지 생성
 * 비MRC PDF: JPEG/PNG 이미지 직접 추출
 */
async function extractEmbeddedImage(pdfPath, pageNum) {
  const buf = fs.readFileSync(pdfPath);
  const imageStreams = findImageStreams(buf);

  if (imageStreams.length === 0) return null;

  console.log(`[extractEmbeddedImage] ${imageStreams.length}개 이미지 스트림 발견`);

  // 페이지별 그룹화
  const pages = groupImagesByPage(imageStreams);
  console.log(`[extractEmbeddedImage] ${pages.length}개 페이지 그룹 감지`);

  if (pages.length === 0) return null;

  const pageIdx = Math.min(pageNum - 1, pages.length - 1);
  const page = pages[pageIdx];

  console.log(`[extractEmbeddedImage] 페이지 ${pageNum}: 배경=${page.background ? `${page.background.width}x${page.background.height}` : '없음'}, 마스크=${page.masks.length}개`);
  page.masks.forEach((m, i) => {
    console.log(`  마스크[${i}]: ${m.width}x${m.height}, ${m.data.length}bytes`);
  });

  // MRC 합성: 배경 + 모든 CCITT 마스크 오버레이
  if (page.background && page.masks.length > 0) {
    try {
      const bgData = decodeImageData(page.background);
      if (bgData.length > 2 && bgData[0] === 0xFF && bgData[1] === 0xD8) {
        // 가장 큰 마스크 크기를 기준 해상도로 사용
        const mainMask = page.masks.reduce((a, b) =>
          (a.width * a.height) > (b.width * b.height) ? a : b
        );
        const targetWidth = mainMask.width;
        const targetHeight = mainMask.height;
        const targetAspect = targetWidth / targetHeight;

        // 페이지 크기와 유사한 마스크만 선별 (면적 10% 이상, 가로세로비 유사)
        const compatibleMasks = page.masks.filter(m => {
          const area = m.width * m.height;
          const mainArea = targetWidth * targetHeight;
          const aspect = m.width / m.height;
          return area >= mainArea * 0.1 && Math.abs(aspect - targetAspect) < 0.5;
        });

        console.log(`[extractEmbeddedImage] MRC 합성: ${targetWidth}x${targetHeight}, 호환 마스크 ${compatibleMasks.length}/${page.masks.length}개`);

        // 배경을 마스크 해상도로 스케일업
        let composited = await sharp(bgData)
          .resize(targetWidth, targetHeight, { fit: 'fill' })
          .png()
          .toBuffer();

        // 모든 호환 마스크를 순차 오버레이 (darken = 검은 텍스트만 합성)
        for (const mask of compatibleMasks) {
          try {
            const tiffBuf = wrapCCITTinTIFF(mask.data, mask.width, mask.height);
            let maskPng = await sharp(tiffBuf).png().toBuffer();

            // 마스크 크기가 다르면 타깃에 맞게 리사이즈
            if (mask.width !== targetWidth || mask.height !== targetHeight) {
              maskPng = await sharp(maskPng)
                .resize(targetWidth, targetHeight, { fit: 'fill' })
                .png()
                .toBuffer();
            }

            composited = await sharp(composited)
              .composite([{ input: maskPng, blend: 'darken' }])
              .png()
              .toBuffer();
          } catch (maskErr) {
            console.warn(`[extractEmbeddedImage] 마스크 합성 실패 (${mask.width}x${mask.height}): ${maskErr.message}`);
          }
        }

        console.log(`[extractEmbeddedImage] MRC 합성 성공`);
        return composited;
      }
    } catch (err) {
      console.warn(`[extractEmbeddedImage] MRC 합성 실패: ${err.message}`);
    }
  }

  // CCITT 마스크만 있는 경우
  if (page.masks.length > 0) {
    const mainMask = page.masks.reduce((a, b) =>
      (a.width * a.height) > (b.width * b.height) ? a : b
    );
    try {
      const tiffBuf = wrapCCITTinTIFF(mainMask.data, mainMask.width, mainMask.height);
      const pngBuf = await sharp(tiffBuf).png().toBuffer();
      console.log(`[extractEmbeddedImage] CCITT 단독 변환 성공: ${mainMask.width}x${mainMask.height}`);
      return pngBuf;
    } catch (err) {
      console.warn(`[extractEmbeddedImage] CCITT 변환 실패: ${err.message}`);
    }
  }

  // 배경만 있는 경우
  if (page.background) {
    const bgData = decodeImageData(page.background);
    if (bgData.length > 2 && bgData[0] === 0xFF && bgData[1] === 0xD8) {
      return await sharp(bgData).png().toBuffer();
    }
    if (bgData.length > 4 && bgData[0] === 0x89 && bgData[1] === 0x50) {
      return await sharp(bgData).png().toBuffer();
    }
  }

  return null;
}

/**
 * Ghostscript 직접 호출로 PDF 페이지를 PNG로 렌더링
 * @param {string} pdfPath - PDF 파일 경로
 * @param {number} pageNum - 페이지 번호 (1-indexed)
 * @param {number} dpi - 렌더링 DPI (기본 300)
 * @returns {Promise<Buffer>} PNG 이미지 버퍼
 */
async function renderPageWithGhostscript(pdfPath, pageNum, dpi = 300) {
  const gsPath = process.platform === 'win32'
    ? 'C:/Program Files/gs/gs10.05.0/bin/gswin64c.exe'
    : 'gs';
  const tmpFile = path.join(outputDir, `_gs_tmp_${Date.now()}_${pageNum}.png`);

  // Windows 경로를 forward slash로 변환 (GS 호환)
  const gsPdfPath = pdfPath.replace(/\\/g, '/');
  const gsTmpFile = tmpFile.replace(/\\/g, '/');

  // 파일 크기 기반 타임아웃 (최소 30초, 최대 180초)
  const fileSize = fs.statSync(pdfPath).size;
  const timeout = Math.max(30000, Math.min(Math.round(fileSize / 10000), 180000));

  console.log(`[GS] 시작: page ${pageNum}, dpi ${dpi}, timeout ${timeout}ms, file ${gsPdfPath}`);

  const args = [
    '-dNOPAUSE',
    '-dBATCH',
    '-dSAFER',
    '-sDEVICE=png16m',
    `-r${dpi}`,
    `-dFirstPage=${pageNum}`,
    `-dLastPage=${pageNum}`,
    `-sOutputFile=${gsTmpFile}`,
    gsPdfPath
  ];

  return new Promise((resolve, reject) => {
    execFile(gsPath, args, { timeout }, (error, stdout, stderr) => {
      if (error) {
        console.warn(`[GS] 실패 (page ${pageNum}): ${error.message}`);
        // 임시 파일 정리 시도
        try { fs.unlinkSync(tmpFile); } catch {}
        return reject(new Error(`Ghostscript 실패: ${error.message}`));
      }

      try {
        const buf = fs.readFileSync(tmpFile);
        fs.unlinkSync(tmpFile);
        console.log(`[GS] 성공: page ${pageNum}, ${buf.length} bytes`);
        resolve(buf);
      } catch (readErr) {
        reject(new Error(`GS 출력 파일 읽기 실패: ${readErr.message}`));
      }
    });
  });
}

/**
 * PDF 페이지 수를 가져옴 (pdfjs-dist → pdf-lib → 이미지 스트림 카운트 순으로 시도)
 */
async function getPageCount(filePath) {
  // 1차: pdfjs-dist
  try {
    const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(fs.readFileSync(filePath));
    const doc = await pdfjsLib.getDocument({ data }).promise;
    const numPages = doc.numPages;
    await doc.destroy();
    return numPages;
  } catch {
    // pdfjs-dist 실패
  }

  // 2차: pdf-lib
  try {
    const pdfBytes = fs.readFileSync(filePath);
    const srcDoc = await PDFDocument.load(pdfBytes);
    return srcDoc.getPageCount();
  } catch {
    // pdf-lib 실패
  }

  // 3차: binary-safe 이미지 스트림 카운트 (스캔본/MRC PDF)
  const imageStreams = findImageStreams(fs.readFileSync(filePath));
  if (imageStreams.length > 0) {
    // MRC PDF: 페이지당 배경(JPEG) + 마스크(CCITT) 2개 이미지
    const masks = imageStreams.filter(s => s.isImageMask || s.filters.includes('CCITTFaxDecode'));
    const nonMasks = imageStreams.filter(s => !s.isImageMask && !s.filters.includes('CCITTFaxDecode'));
    if (masks.length > 0 && nonMasks.length > 0) {
      return Math.max(masks.length, nonMasks.length);
    }
    return imageStreams.length;
  }
  throw new Error('PDF 페이지 수를 확인할 수 없습니다.');
}

/**
 * OCR 전용 이미지 전처리 파이프라인
 * grayscale → normalize → sharpen → extend(테두리 패딩)
 * median/threshold 제거: 저품질 MRC 합성 이미지에서 텍스트 파괴 방지
 * @param {Buffer} imageBuffer - 원본 이미지 버퍼
 * @returns {Promise<Buffer>} 전처리된 이미지 버퍼
 */
async function preprocessForOCR(imageBuffer) {
  return sharp(imageBuffer)
    .grayscale()
    .normalize()
    .sharpen({ sigma: 1.0 })
    .extend({ top: 10, bottom: 10, left: 10, right: 10, background: '#FFFFFF' })
    .toBuffer();
}

/**
 * PDF의 모든 페이지를 OCR하여 텍스트 배열 반환
 * @param {string} filePath - PDF 파일 경로
 * @param {string} lang - 언어 ('kor+eng+jpn' 등)
 * @param {Function} [onProgress] - 진행률 콜백 ({current, total, page, phase}) => void
 * @returns {Promise<Array<{page: number, text: string, confidence: number}>>}
 */
async function ocrAllPages(filePath, lang = 'kor+eng', onProgress = null) {
  const pageCount = await getPageCount(filePath);

  const results = [];

  // Tesseract 워커 생성 (재사용) + 파라미터 튜닝
  const worker = await Tesseract.createWorker(lang);
  await worker.setParameters({
    tessedit_pageseg_mode: '3',       // AUTO - 전체 페이지 분석
    user_defined_dpi: '300',
    preserve_interword_spaces: '1',
  });

  for (let i = 1; i <= pageCount; i++) {
    try {
      if (onProgress) onProgress({ current: i, total: pageCount, page: i, phase: 'ocr' });

      // pdfjs-dist로 페이지를 이미지로 렌더링 (OCR 모드: GS 300 DPI 우선)
      let imageBuffer = await renderPageToImage(filePath, i, 2.0, true);

      // OCR 전용 전처리
      imageBuffer = await preprocessForOCR(imageBuffer);

      // OCR 실행
      const { data } = await worker.recognize(imageBuffer);
      results.push({
        page: i,
        text: data.text,
        confidence: data.confidence
      });
    } catch (pageErr) {
      console.error(`Page ${i} OCR error:`, pageErr.message);
      results.push({
        page: i,
        text: '',
        confidence: 0
      });
    }
  }

  await worker.terminate();

  return results;
}

/**
 * OCR 텍스트에서 파일명을 추출하는 유틸
 * @param {string} text - OCR 텍스트
 * @param {object} options
 * @param {string} [options.mode='first_line'] - 'first_line' | 'regex' | 'line_number'
 * @param {string} [options.pattern] - regex 패턴 (mode='regex'일 때)
 * @param {number} [options.lineNumber=1] - 사용할 줄 번호 (mode='line_number'일 때)
 * @param {number} [options.maxLength=80] - 최대 파일명 길이
 * @returns {string} 안전한 파일명 문자열
 */
function extractFilenameFromOcr(text, options = {}) {
  const {
    mode = 'first_line',
    pattern,
    lineNumber = 1,
    maxLength = 80
  } = options;

  let extracted = '';

  if (mode === 'regex' && pattern) {
    try {
      const match = text.match(new RegExp(pattern));
      if (match) {
        extracted = match[1] || match[0]; // 캡처 그룹 우선
      }
    } catch { /* ignore invalid regex */ }
  } else if (mode === 'line_number') {
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (lines.length >= lineNumber) {
      extracted = lines[lineNumber - 1];
    }
  } else {
    // first_line: 첫 번째 의미있는 줄
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 2);
    extracted = lines[0] || '';
  }

  // 파일명 안전 처리
  extracted = extracted
    .replace(/[<>:"/\\|?*\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .substring(0, maxLength);

  return extracted || '';
}

/**
 * OCR 기반 분할: 각 페이지를 OCR 텍스트로 파일명을 붙여 개별 PDF로 분할 → zip
 * @param {string} filePath - PDF 경로
 * @param {object} options
 * @param {string} [options.lang='kor+eng']
 * @param {string} [options.filenameMode='first_line'] - 'first_line' | 'regex' | 'line_number'
 * @param {string} [options.filenamePattern] - regex 패턴
 * @param {number} [options.filenameLineNumber=1] - 줄 번호
 * @returns {Promise<{outputId, filename, pages: Array}>}
 */
async function ocrSplit(filePath, options = {}) {
  const archiver = require('archiver');
  const {
    lang = 'kor+eng',
    filenameMode = 'first_line',
    filenamePattern,
    filenameLineNumber = 1
  } = options;

  const pdfBytes = fs.readFileSync(filePath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const pageCount = srcDoc.getPageCount();

  // OCR 실행
  const ocrResults = await ocrAllPages(filePath, lang);

  // 파일명 중복 처리용 카운터
  const nameCount = {};

  const pages = ocrResults.map(r => {
    let name = extractFilenameFromOcr(r.text, {
      mode: filenameMode,
      pattern: filenamePattern,
      lineNumber: filenameLineNumber
    });

    if (!name) {
      name = `page_${r.page}`;
    }

    // 중복 파일명 처리
    if (nameCount[name]) {
      nameCount[name]++;
      name = `${name} (${nameCount[name]})`;
    } else {
      nameCount[name] = 1;
    }

    return {
      page: r.page,
      filename: name,
      preview: r.text.substring(0, 150),
      confidence: r.confidence
    };
  });

  // zip 생성
  const outputId = uuidv4() + '.zip';
  const zipPath = path.join(outputDir, outputId);

  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 5 } });

    output.on('close', () => {
      resolve({
        outputId,
        filename: 'ocr_split.zip',
        pages
      });
    });

    archive.on('error', reject);
    archive.pipe(output);

    (async () => {
      for (let i = 0; i < pageCount; i++) {
        const newDoc = await PDFDocument.create();
        const [copiedPage] = await newDoc.copyPages(srcDoc, [i]);
        newDoc.addPage(copiedPage);
        const newPdfBytes = await newDoc.save();
        archive.append(Buffer.from(newPdfBytes), { name: `${pages[i].filename}.pdf` });
      }
      await archive.finalize();
    })().catch(reject);
  });
}

/**
 * 조건에 따라 페이지 필터링
 * @param {Array<{page: number, text: string}>} ocrResults
 * @param {object} criteria
 * @param {string} criteria.keyword - 검색 키워드 (쉼표로 다중 키워드)
 * @param {string} criteria.matchMode - 'include' | 'exclude'
 * @param {string} criteria.logicMode - 'and' | 'or' (다중 키워드 시)
 * @param {boolean} criteria.useRegex - 정규식 사용 여부
 * @param {boolean} criteria.caseSensitive - 대소문자 구분
 * @returns {number[]} 매칭된 페이지 번호 (1-indexed)
 */
function filterPages(ocrResults, criteria) {
  const {
    keyword,
    matchMode = 'include',
    logicMode = 'or',
    useRegex = false,
    caseSensitive = false
  } = criteria;

  // 키워드 파싱 (쉼표 구분)
  const keywords = keyword.split(',').map(k => k.trim()).filter(k => k.length > 0);

  if (keywords.length === 0) return [];

  const matchedPages = [];

  for (const result of ocrResults) {
    const text = caseSensitive ? result.text : result.text.toLowerCase();
    let matches;

    if (logicMode === 'and') {
      // 모든 키워드가 포함되어야 함
      matches = keywords.every(kw => {
        if (useRegex) {
          try {
            const flags = caseSensitive ? 'g' : 'gi';
            const regex = new RegExp(kw, flags);
            return regex.test(result.text);
          } catch { return false; }
        } else {
          const searchKw = caseSensitive ? kw : kw.toLowerCase();
          return text.includes(searchKw);
        }
      });
    } else {
      // 하나라도 포함되면 됨
      matches = keywords.some(kw => {
        if (useRegex) {
          try {
            const flags = caseSensitive ? 'g' : 'gi';
            const regex = new RegExp(kw, flags);
            return regex.test(result.text);
          } catch { return false; }
        } else {
          const searchKw = caseSensitive ? kw : kw.toLowerCase();
          return text.includes(searchKw);
        }
      });
    }

    // include: 매칭된 페이지 추출, exclude: 매칭되지 않은 페이지 추출
    if (matchMode === 'include' && matches) {
      matchedPages.push(result.page);
    } else if (matchMode === 'exclude' && !matches) {
      matchedPages.push(result.page);
    }
  }

  return matchedPages;
}

/**
 * OCR 기반 페이지 추출 (메인 함수)
 * @param {string} filePath
 * @param {object} criteria
 * @param {string} criteria.keyword
 * @param {string} criteria.matchMode
 * @param {string} criteria.logicMode
 * @param {boolean} criteria.useRegex
 * @param {boolean} criteria.caseSensitive
 * @param {string} criteria.lang
 * @returns {Promise<{outputId: string, filename: string, matchedPages: number[], ocrResults: Array}>}
 */
async function ocrExtract(filePath, criteria) {
  const lang = criteria.lang || 'kor+eng';

  // 1. 모든 페이지 OCR
  const ocrResults = ocrAllPages(filePath, lang);
  const resolvedResults = await ocrResults;

  // 2. 조건에 따라 필터링
  const matchedPages = filterPages(resolvedResults, criteria);

  if (matchedPages.length === 0) {
    return {
      outputId: null,
      filename: null,
      matchedPages: [],
      ocrResults: resolvedResults.map(r => ({
        page: r.page,
        preview: r.text.substring(0, 200),
        confidence: r.confidence
      }))
    };
  }

  // 3. 매칭된 페이지로 새 PDF 생성
  const pdfBytes = fs.readFileSync(filePath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const newDoc = await PDFDocument.create();

  const indices = matchedPages.map(p => p - 1);
  const copiedPages = await newDoc.copyPages(srcDoc, indices);
  copiedPages.forEach(page => newDoc.addPage(page));

  const newBytes = await newDoc.save();
  const outputId = uuidv4() + '.pdf';
  fs.writeFileSync(path.join(outputDir, outputId), newBytes);

  // 파일명에 키워드 반영
  const safeKeyword = criteria.keyword
    .replace(/[<>:"/\\|?*]/g, '_')
    .substring(0, 50);

  return {
    outputId,
    filename: `ocr_${safeKeyword}.pdf`,
    matchedPages,
    ocrResults: resolvedResults.map(r => ({
      page: r.page,
      preview: r.text.substring(0, 200),
      confidence: r.confidence
    }))
  };
}

/**
 * Excel 조건부 OCR 추출
 *
 * Excel 파일의 지정 컬럼(키워드 컬럼)의 각 행 값을 OCR 텍스트와 비교.
 * 매칭되면 해당 페이지부터 extractCount 페이지를 추출.
 * 선택적으로 추출 페이지 수 컬럼도 지정 가능.
 *
 * @param {string} pdfPath - PDF 파일 경로
 * @param {string} excelPath - Excel 파일 경로
 * @param {object} options
 * @param {string} options.keywordColumn - 키워드가 있는 컬럼명 (예: 'A', '이름', '키워드')
 * @param {string} [options.countColumn] - 추출 페이지 수가 있는 컬럼명 (없으면 기본값 사용)
 * @param {string} [options.filenameColumn] - 출력 파일명 컬럼 (없으면 키워드를 파일명으로 사용)
 * @param {number} [options.defaultCount=1] - 기본 추출 페이지 수
 * @param {string} [options.lang='kor+eng'] - OCR 언어
 * @param {string} [options.outputMode='zip'] - 'zip' (행별 개별 PDF → zip) | 'single' (하나의 PDF)
 * @returns {Promise<{outputId, filename, results: Array, ocrResults: Array}>}
 */
async function excelConditionalExtract(pdfPath, excelPath, options = {}, onProgress = null) {
  const XLSX = require('xlsx');
  const archiver = require('archiver');

  const {
    keywordColumn,
    countColumn,
    filenameColumn,
    defaultCount = 1,
    lang = 'kor+eng',
    outputMode = 'zip'
  } = options;

  // 1. Excel 파싱
  const workbook = XLSX.readFile(excelPath);
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet);

  if (rows.length === 0) {
    throw new Error('Excel 파일에 데이터가 없습니다.');
  }

  // 컬럼명 자동 탐색
  const headers = Object.keys(rows[0]);
  const kwCol = headers.find(h => h === keywordColumn) || headers[0];

  let cntCol = null;
  if (countColumn) {
    cntCol = headers.find(h => h === countColumn) || null;
  }

  let fnCol = null;
  if (filenameColumn) {
    fnCol = headers.find(h => h === filenameColumn) || null;
  }

  // 2. Excel에서 조건 목록 추출
  const conditions = rows
    .map((row, idx) => {
      const keyword = String(row[kwCol] || '').trim();
      let count = defaultCount;
      if (cntCol && row[cntCol] !== undefined) {
        const parsed = parseInt(row[cntCol]);
        if (!isNaN(parsed) && parsed > 0) count = parsed;
      }
      // 파일명: filenameColumn > keyword
      let filename = keyword;
      if (fnCol && row[fnCol]) {
        filename = String(row[fnCol]).trim();
      }
      // 파일명에서 위험한 문자 제거
      filename = filename.replace(/[<>:"/\\|?*]/g, '_').substring(0, 100);
      return { rowIndex: idx + 2, keyword, count, filename };
    })
    .filter(c => c.keyword.length > 0);

  if (conditions.length === 0) {
    throw new Error(`컬럼 "${kwCol}"에 유효한 키워드가 없습니다.`);
  }

  // 3. PDF OCR
  const ocrResults = await ocrAllPages(pdfPath, lang, onProgress);
  const pdfBytes = fs.readFileSync(pdfPath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const totalPages = srcDoc.getPageCount();

  // 4. 각 조건에 대해 매칭 및 페이지 수집 (fuzzy matching 적용)
  if (onProgress) onProgress({ current: 0, total: conditions.length, page: 0, phase: 'matching' });
  const extractionResults = [];
  const allExtractPages = new Set();

  for (const cond of conditions) {
    const matchedPages = [];

    for (const ocr of ocrResults) {
      const result = fuzzyMatch(ocr.text, cond.keyword);
      if (result) {
        matchedPages.push(ocr.page);
      }
    }

    const pagesToExtract = [];
    for (const startPage of matchedPages) {
      for (let offset = 0; offset < cond.count; offset++) {
        const p = startPage + offset;
        if (p <= totalPages) {
          pagesToExtract.push(p);
          allExtractPages.add(p);
        }
      }
    }

    extractionResults.push({
      rowIndex: cond.rowIndex,
      keyword: cond.keyword,
      filename: cond.filename,
      count: cond.count,
      matchedStartPages: matchedPages,
      extractedPages: [...new Set(pagesToExtract)].sort((a, b) => a - b)
    });
  }

  // 매칭된 결과가 없는 경우
  const matchedResults = extractionResults.filter(r => r.extractedPages.length > 0);

  if (matchedResults.length === 0) {
    return {
      outputId: null,
      filename: null,
      totalExtracted: 0,
      extractedPages: [],
      results: extractionResults,
      ocrResults: ocrResults.map(r => ({
        page: r.page,
        preview: r.text.substring(0, 200),
        confidence: r.confidence
      }))
    };
  }

  // 5. 결과 생성
  if (outputMode === 'zip' && matchedResults.length > 0) {
    // 각 행별로 개별 PDF 생성 → zip
    const outputId = uuidv4() + '.zip';
    const zipPath = path.join(outputDir, outputId);

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 5 } });

      output.on('close', () => {
        const sortedPages = [...allExtractPages].sort((a, b) => a - b);
        resolve({
          outputId,
          filename: 'excel_extracted.zip',
          totalExtracted: sortedPages.length,
          extractedPages: sortedPages,
          results: extractionResults,
          ocrResults: ocrResults.map(r => ({
            page: r.page,
            preview: r.text.substring(0, 200),
            confidence: r.confidence
          }))
        });
      });

      archive.on('error', reject);
      archive.pipe(output);

      (async () => {
        for (const result of matchedResults) {
          const newDoc = await PDFDocument.create();
          const indices = result.extractedPages.map(p => p - 1);
          const copiedPages = await newDoc.copyPages(srcDoc, indices);
          copiedPages.forEach(page => newDoc.addPage(page));
          const pdfBytes = await newDoc.save();
          archive.append(Buffer.from(pdfBytes), { name: `${result.filename}.pdf` });
        }
        await archive.finalize();
      })().catch(reject);
    });
  } else {
    // 하나의 PDF로 합쳐서 출력
    const sortedPages = [...allExtractPages].sort((a, b) => a - b);
    const newDoc = await PDFDocument.create();
    const indices = sortedPages.map(p => p - 1);
    const copiedPages = await newDoc.copyPages(srcDoc, indices);
    copiedPages.forEach(page => newDoc.addPage(page));

    const newBytes = await newDoc.save();
    const outputId = uuidv4() + '.pdf';
    fs.writeFileSync(path.join(outputDir, outputId), newBytes);

    return {
      outputId,
      filename: 'excel_extracted.pdf',
      totalExtracted: sortedPages.length,
      extractedPages: sortedPages,
      results: extractionResults,
      ocrResults: ocrResults.map(r => ({
        page: r.page,
        preview: r.text.substring(0, 200),
        confidence: r.confidence
      }))
    };
  }
}

/**
 * Excel 조건 추출 샘플 미리보기
 *
 * PDF의 첫 N페이지만 OCR하고 Excel 데이터와 매칭하여
 * 사용자가 결과를 미리 확인할 수 있도록 한다.
 *
 * @param {string} pdfPath - PDF 파일 경로
 * @param {string} excelPath - Excel 파일 경로
 * @param {object} options
 * @param {string} [options.keywordColumn] - 키워드 컬럼명
 * @param {string} [options.countColumn] - 추출 페이지 수 컬럼명
 * @param {string} [options.filenameColumn] - 출력 파일명 컬럼명
 * @param {number} [options.defaultCount=1] - 기본 추출 페이지 수
 * @param {string} [options.lang='kor+eng'] - OCR 언어
 * @param {number} [options.samplePages=3] - 샘플 OCR 페이지 수
 * @returns {Promise<{headers, rows, conditions, totalPdfPages, sampleOcrResults, sampleMatches}>}
 */
async function excelSamplePreview(pdfPath, excelPath, options = {}) {
  const XLSX = require('xlsx');

  const {
    keywordColumn,
    countColumn,
    filenameColumn,
    defaultCount = 1,
    lang = 'kor+eng',
    samplePages = 3
  } = options;

  // 1. Excel 파싱
  const workbook = XLSX.readFile(excelPath);
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet);

  if (rows.length === 0) {
    throw new Error('Excel 파일에 데이터가 없습니다.');
  }

  const headers = Object.keys(rows[0]);
  const kwCol = headers.find(h => h === keywordColumn) || headers[0];

  let cntCol = null;
  if (countColumn) {
    cntCol = headers.find(h => h === countColumn) || null;
  }

  let fnCol = null;
  if (filenameColumn) {
    fnCol = headers.find(h => h === filenameColumn) || null;
  }

  // 조건 목록 추출
  const conditions = rows
    .map((row, idx) => {
      const keyword = String(row[kwCol] || '').trim();
      let count = defaultCount;
      if (cntCol && row[cntCol] !== undefined) {
        const parsed = parseInt(row[cntCol]);
        if (!isNaN(parsed) && parsed > 0) count = parsed;
      }
      let filename = keyword;
      if (fnCol && row[fnCol]) {
        filename = String(row[fnCol]).trim();
      }
      filename = filename.replace(/[<>:"/\\|?*]/g, '_').substring(0, 100);
      return { rowIndex: idx + 2, keyword, count, filename };
    })
    .filter(c => c.keyword.length > 0);

  // 2. PDF 전체 페이지 수 확인
  const pdfBytes = fs.readFileSync(pdfPath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const totalPdfPages = srcDoc.getPageCount();

  // 3. 샘플 페이지만 OCR (첫 N페이지)
  const pagesToOcr = Math.min(samplePages, totalPdfPages);
  const worker = await Tesseract.createWorker(lang);
  await worker.setParameters({
    tessedit_pageseg_mode: '3',       // AUTO - 전체 페이지 분석
    user_defined_dpi: '300',
    preserve_interword_spaces: '1',
  });
  const sampleOcrResults = [];

  for (let i = 1; i <= pagesToOcr; i++) {
    try {
      let imageBuffer = await renderPageToImage(pdfPath, i, 2.0, true);
      imageBuffer = await preprocessForOCR(imageBuffer);

      const { data } = await worker.recognize(imageBuffer);
      sampleOcrResults.push({
        page: i,
        text: data.text,
        preview: data.text.substring(0, 300),
        confidence: data.confidence
      });
    } catch (pageErr) {
      console.error(`Sample page ${i} OCR error:`, pageErr.message);
      sampleOcrResults.push({
        page: i,
        text: '',
        preview: '',
        confidence: 0
      });
    }
  }

  await worker.terminate();

  // 4. 샘플 매칭: 각 조건을 샘플 OCR 결과와 매칭 (fuzzy matching 적용)
  const sampleMatches = conditions.map(cond => {
    const matched = [];
    for (const ocr of sampleOcrResults) {
      const result = fuzzyMatch(ocr.text, cond.keyword);
      if (result) {
        matched.push({
          page: ocr.page,
          confidence: ocr.confidence,
          similarity: result.similarity,
          matchedText: result.matchedText,
          snippet: extractSnippetFuzzy(ocr.text, result.index, result.matchedText.length, 50)
        });
      }
    }
    return {
      rowIndex: cond.rowIndex,
      keyword: cond.keyword,
      count: cond.count,
      filename: cond.filename,
      matchedInSample: matched
    };
  });

  // 5. Excel 행 미리보기 (최대 20행)
  const rowsPreview = rows.slice(0, 20).map((row, idx) => {
    const obj = {};
    headers.forEach(h => { obj[h] = row[h] !== undefined ? String(row[h]) : ''; });
    return obj;
  });

  return {
    headers,
    keywordColumn: kwCol,
    countColumn: cntCol,
    filenameColumn: fnCol,
    totalExcelRows: rows.length,
    totalConditions: conditions.length,
    rowsPreview,
    totalPdfPages,
    samplePagesOcred: pagesToOcr,
    sampleOcrResults: sampleOcrResults.map(r => ({
      page: r.page,
      preview: r.preview,
      confidence: r.confidence
    })),
    sampleMatches
  };
}

/**
 * Levenshtein 편집 거리 계산 (2-row DP)
 */
function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array(b.length + 1);

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

/**
 * OCR 혼동 문자 정규화 (모양이 비슷한 문자를 통일)
 * O/o → 0, l/I/| → 1
 */
function normalizeOCR(text) {
  return text
    .replace(/[Oo]/g, '0')
    .replace(/[lI|]/g, '1')
    .toLowerCase();
}

/**
 * 유사 매칭 (fuzzy matching)
 * 1단계: 정확한 substring 매칭
 * 2단계: OCR 정규화 후 정확 매칭 (O→0, l→1 등)
 * 3단계: 슬라이딩 윈도우 Levenshtein 비교 + 숫자열 검증
 * @param {string} text - OCR 텍스트
 * @param {string} keyword - 검색 키워드
 * @param {number} threshold - 유사도 임계값 (0~1, 기본 0.7)
 * @returns {{ matched: boolean, index: number, similarity: number, matchedText: string } | null}
 */
function fuzzyMatch(text, keyword, threshold = 0.7) {
  const lowerText = text.toLowerCase();
  const lowerKw = keyword.toLowerCase();

  // 1단계: 정확한 substring 매칭
  const exactIdx = lowerText.indexOf(lowerKw);
  if (exactIdx !== -1) {
    return { matched: true, index: exactIdx, similarity: 1.0, matchedText: text.substring(exactIdx, exactIdx + keyword.length) };
  }

  // 2단계: OCR 정규화 후 정확 매칭 (O→0, l→1 등 형태 혼동 보정)
  const normText = normalizeOCR(text);
  const normKw = normalizeOCR(keyword);
  const normIdx = normText.indexOf(normKw);
  if (normIdx !== -1) {
    return { matched: true, index: normIdx, similarity: 0.95, matchedText: text.substring(normIdx, normIdx + keyword.length) };
  }

  // 3단계: 슬라이딩 윈도우 fuzzy 매칭
  const kwLen = lowerKw.length;
  if (kwLen <= 2) return null; // 너무 짧은 키워드는 fuzzy 스킵 (오탐 방지)

  const minWin = Math.max(1, Math.floor(kwLen * 0.7));
  const maxWin = Math.ceil(kwLen * 1.3);

  let bestSimilarity = 0;
  let bestIndex = -1;
  let bestMatchedText = '';

  for (let winSize = minWin; winSize <= maxWin; winSize++) {
    for (let i = 0; i <= lowerText.length - winSize; i++) {
      const window = lowerText.substring(i, i + winSize);
      const dist = levenshteinDistance(lowerKw, window);
      const similarity = 1 - dist / Math.max(kwLen, winSize);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        bestIndex = i;
        bestMatchedText = text.substring(i, i + winSize);
      }
    }
  }

  if (bestSimilarity >= threshold) {
    // 숫자열 검증: OCR 정규화 후 숫자 시퀀스가 다르면 다른 식별자로 판단
    const kwDigits = normKw.replace(/[^0-9]/g, '');
    const matchedDigits = normalizeOCR(bestMatchedText).replace(/[^0-9]/g, '');
    if (kwDigits.length > 0 && matchedDigits.length > 0 && kwDigits !== matchedDigits) {
      return null;
    }
    return { matched: true, index: bestIndex, similarity: bestSimilarity, matchedText: bestMatchedText };
  }
  return null;
}

/**
 * 텍스트에서 키워드 주변 스니펫을 추출
 */
function extractSnippet(text, keyword, contextChars) {
  const lowerText = text.toLowerCase();
  const lowerKw = keyword.toLowerCase();
  const idx = lowerText.indexOf(lowerKw);
  if (idx === -1) return '';

  const start = Math.max(0, idx - contextChars);
  const end = Math.min(text.length, idx + keyword.length + contextChars);
  let snippet = text.substring(start, end).replace(/\n/g, ' ');
  if (start > 0) snippet = '...' + snippet;
  if (end < text.length) snippet = snippet + '...';
  return snippet;
}

/**
 * fuzzy 매칭 결과 기반 스니펫 추출
 */
function extractSnippetFuzzy(text, matchIndex, matchLength, contextChars) {
  if (matchIndex === -1) return '';
  const start = Math.max(0, matchIndex - contextChars);
  const end = Math.min(text.length, matchIndex + matchLength + contextChars);
  let snippet = text.substring(start, end).replace(/\n/g, ' ');
  if (start > 0) snippet = '...' + snippet;
  if (end < text.length) snippet = snippet + '...';
  return snippet;
}

/**
 * 특정 페이지의 특정 영역만 OCR
 * @param {string} filePath - PDF 파일 경로
 * @param {number} pageNum - 페이지 번호 (1-indexed)
 * @param {object} region - { x, y, width, height } (0~1 비율 좌표)
 * @param {string} lang - OCR 언어
 * @returns {Promise<{text: string, confidence: number}>}
 */
async function ocrPageRegion(filePath, pageNum, region, lang = 'kor+eng') {
  // 1. 페이지를 이미지로 렌더링
  let imageBuffer = await renderPageToImage(filePath, pageNum, 2.0, true);

  // 2. 이미지 크기 확인 후 영역 크롭
  const metadata = await sharp(imageBuffer).metadata();
  const imgWidth = metadata.width;
  const imgHeight = metadata.height;

  const left = Math.round(region.x * imgWidth);
  const top = Math.round(region.y * imgHeight);
  const width = Math.round(region.width * imgWidth);
  const height = Math.round(region.height * imgHeight);

  // 범위 보정
  const extractLeft = Math.max(0, Math.min(left, imgWidth - 1));
  const extractTop = Math.max(0, Math.min(top, imgHeight - 1));
  const extractWidth = Math.min(width, imgWidth - extractLeft);
  const extractHeight = Math.min(height, imgHeight - extractTop);

  if (extractWidth <= 0 || extractHeight <= 0) {
    return { text: '', confidence: 0 };
  }

  // 3. Sharp로 크롭 + 전처리
  // OCR 최소 해상도 보장: 짧은 변이 600px 미만이면 확대 (Tesseract 권장 문자 높이 40px 보장)
  const minDim = Math.min(extractWidth, extractHeight);
  const upscale = minDim < 600 ? Math.ceil(600 / minDim) : 1;

  let pipeline = sharp(imageBuffer)
    .extract({ left: extractLeft, top: extractTop, width: extractWidth, height: extractHeight });

  if (upscale > 1) {
    pipeline = pipeline.resize(extractWidth * upscale, extractHeight * upscale, {
      kernel: sharp.kernel.lanczos3
    });
  }

  imageBuffer = await pipeline.toBuffer();

  // OCR 전용 전처리
  imageBuffer = await preprocessForOCR(imageBuffer);

  // 4. OCR 실행 (영역 크기에 따라 PSM 결정)
  // 가로가 세로의 4배 이상이면 단일 라인(7), 아니면 단일 블록(6)
  const aspectRatio = extractWidth / Math.max(extractHeight, 1);
  const psm = aspectRatio >= 4 ? '7' : '6';
  const worker = await Tesseract.createWorker(lang);
  await worker.setParameters({
    tessedit_pageseg_mode: psm,
    user_defined_dpi: '300',
    preserve_interword_spaces: '1',
  });
  const { data } = await worker.recognize(imageBuffer);
  await worker.terminate();

  return {
    text: data.text,
    confidence: data.confidence
  };
}

/**
 * 샘플 페이지 영역 OCR + Excel 매칭 미리보기
 * @param {string} pdfPath - PDF 파일 경로
 * @param {object} excelData - { headers, rows, keywordColumn, filenameColumn, countColumn }
 * @param {object} region - { x, y, width, height }
 * @param {object} options
 * @returns {Promise<object>}
 */
async function excelRegionPreview(pdfPath, excelData, region, options = {}) {
  const {
    defaultCount = 1,
    lang = 'kor+eng',
    samplePages = 3
  } = options;

  const { headers, rows, keywordColumn, filenameColumn, countColumn } = excelData;

  if (!rows || rows.length === 0) {
    throw new Error('Excel 데이터가 비어있습니다.');
  }

  const kwCol = keywordColumn || headers[0];
  const cntCol = countColumn || null;
  const fnCol = filenameColumn || null;

  // 조건 목록 추출
  const conditions = rows
    .map((row, idx) => {
      const keyword = String(row[kwCol] || '').trim();
      let count = defaultCount;
      if (cntCol && row[cntCol] !== undefined) {
        const parsed = parseInt(row[cntCol]);
        if (!isNaN(parsed) && parsed > 0) count = parsed;
      }
      let filename = keyword;
      if (fnCol && row[fnCol]) {
        filename = String(row[fnCol]).trim();
      }
      filename = filename.replace(/[<>:"/\\|?*]/g, '_').substring(0, 100);
      return { rowIndex: idx + 2, keyword, count, filename };
    })
    .filter(c => c.keyword.length > 0);

  // PDF 전체 페이지 수 확인
  const pdfBytes = fs.readFileSync(pdfPath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const totalPdfPages = srcDoc.getPageCount();

  // 샘플 페이지만 영역 OCR
  const pagesToOcr = Math.min(samplePages, totalPdfPages);
  const sampleOcrResults = [];

  for (let i = 1; i <= pagesToOcr; i++) {
    try {
      const result = await ocrPageRegion(pdfPath, i, region, lang);
      sampleOcrResults.push({
        page: i,
        text: result.text,
        preview: result.text.substring(0, 300),
        confidence: result.confidence
      });
    } catch (pageErr) {
      console.error(`Sample page ${i} region OCR error:`, pageErr.message);
      sampleOcrResults.push({
        page: i, text: '', preview: '', confidence: 0
      });
    }
  }

  // 샘플 매칭 (fuzzy matching 적용)
  const sampleMatches = conditions.map(cond => {
    const matched = [];
    for (const ocr of sampleOcrResults) {
      const result = fuzzyMatch(ocr.text, cond.keyword);
      if (result) {
        matched.push({
          page: ocr.page,
          confidence: ocr.confidence,
          similarity: result.similarity,
          matchedText: result.matchedText,
          snippet: extractSnippetFuzzy(ocr.text, result.index, result.matchedText.length, 50)
        });
      }
    }
    return {
      rowIndex: cond.rowIndex,
      keyword: cond.keyword,
      count: cond.count,
      filename: cond.filename,
      matchedInSample: matched
    };
  });

  // Excel 행 미리보기 (최대 20행)
  const rowsPreview = rows.slice(0, 20).map(row => {
    const obj = {};
    headers.forEach(h => { obj[h] = row[h] !== undefined ? String(row[h]) : ''; });
    return obj;
  });

  return {
    headers,
    keywordColumn: kwCol,
    countColumn: cntCol,
    filenameColumn: fnCol,
    totalExcelRows: rows.length,
    totalConditions: conditions.length,
    rowsPreview,
    totalPdfPages,
    samplePagesOcred: pagesToOcr,
    sampleOcrResults: sampleOcrResults.map(r => ({
      page: r.page,
      preview: r.preview,
      confidence: r.confidence
    })),
    sampleMatches
  };
}

/**
 * 전체 영역 OCR + Excel 매칭 추출
 * @param {string} pdfPath - PDF 파일 경로
 * @param {object} excelData - { headers, rows, keywordColumn, filenameColumn, countColumn }
 * @param {object} region - { x, y, width, height }
 * @param {object} options
 * @returns {Promise<object>}
 */
async function excelRegionExtract(pdfPath, excelData, region, options = {}, onProgress = null) {
  const archiver = require('archiver');

  const {
    defaultCount = 1,
    lang = 'kor+eng',
    outputMode = 'zip'
  } = options;

  const { headers, rows, keywordColumn, filenameColumn, countColumn } = excelData;

  if (!rows || rows.length === 0) {
    throw new Error('Excel 데이터가 비어있습니다.');
  }

  const kwCol = keywordColumn || headers[0];
  const cntCol = countColumn || null;
  const fnCol = filenameColumn || null;

  // 조건 목록 추출
  const conditions = rows
    .map((row, idx) => {
      const keyword = String(row[kwCol] || '').trim();
      let count = defaultCount;
      if (cntCol && row[cntCol] !== undefined) {
        const parsed = parseInt(row[cntCol]);
        if (!isNaN(parsed) && parsed > 0) count = parsed;
      }
      let filename = keyword;
      if (fnCol && row[fnCol]) {
        filename = String(row[fnCol]).trim();
      }
      filename = filename.replace(/[<>:"/\\|?*]/g, '_').substring(0, 100);
      return { rowIndex: idx + 2, keyword, count, filename };
    })
    .filter(c => c.keyword.length > 0);

  if (conditions.length === 0) {
    throw new Error('유효한 키워드가 없습니다.');
  }

  // PDF OCR (영역만)
  const pdfBytes = fs.readFileSync(pdfPath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const totalPages = srcDoc.getPageCount();

  const ocrResults = [];
  for (let i = 1; i <= totalPages; i++) {
    try {
      if (onProgress) onProgress({ current: i, total: totalPages, page: i, phase: 'ocr' });
      const result = await ocrPageRegion(pdfPath, i, region, lang);
      ocrResults.push({ page: i, text: result.text, confidence: result.confidence });
    } catch (pageErr) {
      console.error(`Page ${i} region OCR error:`, pageErr.message);
      ocrResults.push({ page: i, text: '', confidence: 0 });
    }
  }

  // 각 조건에 대해 매칭 및 페이지 수집 (fuzzy matching 적용)
  if (onProgress) onProgress({ current: 0, total: conditions.length, page: 0, phase: 'matching' });
  const extractionResults = [];
  const allExtractPages = new Set();

  for (const cond of conditions) {
    const matchedPages = [];
    for (const ocr of ocrResults) {
      const result = fuzzyMatch(ocr.text, cond.keyword);
      if (result) {
        matchedPages.push(ocr.page);
      }
    }

    const pagesToExtract = [];
    for (const startPage of matchedPages) {
      for (let offset = 0; offset < cond.count; offset++) {
        const p = startPage + offset;
        if (p <= totalPages) {
          pagesToExtract.push(p);
          allExtractPages.add(p);
        }
      }
    }

    extractionResults.push({
      rowIndex: cond.rowIndex,
      keyword: cond.keyword,
      filename: cond.filename,
      count: cond.count,
      matchedStartPages: matchedPages,
      extractedPages: [...new Set(pagesToExtract)].sort((a, b) => a - b)
    });
  }

  const matchedResults = extractionResults.filter(r => r.extractedPages.length > 0);

  if (matchedResults.length === 0) {
    return {
      outputId: null,
      filename: null,
      totalExtracted: 0,
      extractedPages: [],
      results: extractionResults,
      ocrResults: ocrResults.map(r => ({
        page: r.page,
        preview: r.text.substring(0, 200),
        confidence: r.confidence
      }))
    };
  }

  // 결과 생성
  if (outputMode === 'zip' && matchedResults.length > 0) {
    const outputId = uuidv4() + '.zip';
    const zipPath = path.join(outputDir, outputId);

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 5 } });

      output.on('close', () => {
        const sortedPages = [...allExtractPages].sort((a, b) => a - b);
        resolve({
          outputId,
          filename: 'excel_region_extracted.zip',
          totalExtracted: sortedPages.length,
          extractedPages: sortedPages,
          results: extractionResults,
          ocrResults: ocrResults.map(r => ({
            page: r.page,
            preview: r.text.substring(0, 200),
            confidence: r.confidence
          }))
        });
      });

      archive.on('error', reject);
      archive.pipe(output);

      (async () => {
        for (const result of matchedResults) {
          const newDoc = await PDFDocument.create();
          const indices = result.extractedPages.map(p => p - 1);
          const copiedPages = await newDoc.copyPages(srcDoc, indices);
          copiedPages.forEach(page => newDoc.addPage(page));
          const pdfBytes = await newDoc.save();
          archive.append(Buffer.from(pdfBytes), { name: `${result.filename}.pdf` });
        }
        await archive.finalize();
      })().catch(reject);
    });
  } else {
    const sortedPages = [...allExtractPages].sort((a, b) => a - b);
    const newDoc = await PDFDocument.create();
    const indices = sortedPages.map(p => p - 1);
    const copiedPages = await newDoc.copyPages(srcDoc, indices);
    copiedPages.forEach(page => newDoc.addPage(page));

    const newBytes = await newDoc.save();
    const outputId = uuidv4() + '.pdf';
    fs.writeFileSync(path.join(outputDir, outputId), newBytes);

    return {
      outputId,
      filename: 'excel_region_extracted.pdf',
      totalExtracted: sortedPages.length,
      extractedPages: sortedPages,
      results: extractionResults,
      ocrResults: ocrResults.map(r => ({
        page: r.page,
        preview: r.text.substring(0, 200),
        confidence: r.confidence
      }))
    };
  }
}

module.exports = { ocrExtract, ocrAllPages, filterPages, excelConditionalExtract, ocrSplit, extractFilenameFromOcr, excelSamplePreview, ocrPageRegion, excelRegionPreview, excelRegionExtract };
