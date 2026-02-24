const { PDFDocument, degrees } = require('pdf-lib');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const { v4: uuidv4 } = require('uuid');
const { execFile } = require('child_process');

const outputDir = path.join(__dirname, '..', 'output');

/**
 * Split: 페이지를 개별 또는 그룹 PDF로 분할 → zip
 * @param {string} filePath - 원본 PDF 경로
 * @param {number} groupSize - 그룹 크기 (기본 1 = 페이지당 1파일)
 * @returns {Promise<{outputId: string, filename: string}>}
 */
async function split(filePath, groupSize = 1) {
  const pdfBytes = fs.readFileSync(filePath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const pageCount = srcDoc.getPageCount();

  const outputId = uuidv4();
  const zipPath = path.join(outputDir, `${outputId}.zip`);

  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 5 } });

    output.on('close', () => {
      resolve({ outputId: `${outputId}.zip`, filename: 'split_pages.zip' });
    });

    archive.on('error', reject);
    archive.pipe(output);

    (async () => {
      for (let start = 0; start < pageCount; start += groupSize) {
        const end = Math.min(start + groupSize, pageCount);
        const newDoc = await PDFDocument.create();
        const indices = [];
        for (let i = start; i < end; i++) indices.push(i);
        const copiedPages = await newDoc.copyPages(srcDoc, indices);
        copiedPages.forEach(page => newDoc.addPage(page));
        const newPdfBytes = await newDoc.save();

        if (groupSize === 1) {
          archive.append(Buffer.from(newPdfBytes), { name: `page_${start + 1}.pdf` });
        } else {
          archive.append(Buffer.from(newPdfBytes), { name: `pages_${start + 1}-${end}.pdf` });
        }
      }
      await archive.finalize();
    })().catch(reject);
  });
}

/**
 * Merge: 여러 PDF를 하나로 병합
 * @param {string[]} filePaths - PDF 파일 경로 배열 (순서대로)
 * @returns {Promise<{outputId: string, filename: string}>}
 */
async function merge(filePaths) {
  const mergedDoc = await PDFDocument.create();

  for (const fp of filePaths) {
    const pdfBytes = fs.readFileSync(fp);
    const srcDoc = await PDFDocument.load(pdfBytes);
    const indices = srcDoc.getPages().map((_, i) => i);
    const copiedPages = await mergedDoc.copyPages(srcDoc, indices);
    copiedPages.forEach(page => mergedDoc.addPage(page));
  }

  const mergedBytes = await mergedDoc.save();
  const outputId = uuidv4() + '.pdf';
  fs.writeFileSync(path.join(outputDir, outputId), mergedBytes);

  return { outputId, filename: 'merged.pdf' };
}

/**
 * Extract: 선택한 페이지만 추출
 * @param {string} filePath - 원본 PDF 경로
 * @param {number[]} pages - 1-indexed 페이지 번호 배열
 * @returns {Promise<{outputId: string, filename: string}>}
 */
async function extract(filePath, pages) {
  const pdfBytes = fs.readFileSync(filePath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const newDoc = await PDFDocument.create();

  // 1-indexed → 0-indexed
  const indices = pages.map(p => p - 1);
  const copiedPages = await newDoc.copyPages(srcDoc, indices);
  copiedPages.forEach(page => newDoc.addPage(page));

  const newBytes = await newDoc.save();
  const outputId = uuidv4() + '.pdf';
  fs.writeFileSync(path.join(outputDir, outputId), newBytes);

  return { outputId, filename: 'extracted.pdf' };
}

/**
 * Rotate: 지정 페이지 회전
 * @param {string} filePath - 원본 PDF 경로
 * @param {Array<{page: number, angle: number}>} rotations - page: 1-indexed, angle: 90, 180, 270
 * @returns {Promise<{outputId: string, filename: string}>}
 */
async function rotate(filePath, rotations) {
  const pdfBytes = fs.readFileSync(filePath);
  const doc = await PDFDocument.load(pdfBytes);

  for (const { page, angle } of rotations) {
    const p = doc.getPage(page - 1);
    const currentRotation = p.getRotation().angle;
    p.setRotation(degrees(currentRotation + angle));
  }

  const newBytes = await doc.save();
  const outputId = uuidv4() + '.pdf';
  fs.writeFileSync(path.join(outputDir, outputId), newBytes);

  return { outputId, filename: 'rotated.pdf' };
}

/**
 * Reorder: 페이지 순서 변경
 * @param {string} filePath - 원본 PDF 경로
 * @param {number[]} order - 새 순서 (1-indexed 페이지 번호 배열)
 * @returns {Promise<{outputId: string, filename: string}>}
 */
async function reorder(filePath, order) {
  const pdfBytes = fs.readFileSync(filePath);
  const srcDoc = await PDFDocument.load(pdfBytes);
  const newDoc = await PDFDocument.create();

  const indices = order.map(p => p - 1);
  const copiedPages = await newDoc.copyPages(srcDoc, indices);
  copiedPages.forEach(page => newDoc.addPage(page));

  const newBytes = await newDoc.save();
  const outputId = uuidv4() + '.pdf';
  fs.writeFileSync(path.join(outputDir, outputId), newBytes);

  return { outputId, filename: 'reordered.pdf' };
}

/**
 * Compress: Ghostscript로 PDF 압축
 * @param {string} filePath - 원본 PDF 경로
 * @param {string} mode - 'lossless' | 'lossy'
 * @param {string} quality - lossy 전용: 'screen' | 'ebook' | 'printer' | 'prepress'
 * @returns {Promise<{outputId: string, filename: string, originalSize: number, compressedSize: number}>}
 */
async function compress(filePath, mode = 'lossless', quality = 'ebook') {
  const gsPath = process.platform === 'win32'
    ? 'C:/Program Files/gs/gs10.05.0/bin/gswin64c.exe'
    : 'gs';

  const originalSize = fs.statSync(filePath).size;
  const outputId = uuidv4() + '.pdf';
  const outputPath = path.join(outputDir, outputId);

  const gsInput = filePath.replace(/\\/g, '/');
  const gsOutput = outputPath.replace(/\\/g, '/');

  // 파일 크기 기반 타임아웃 (최소 60초, 최대 600초)
  const timeout = Math.max(60000, Math.min(Math.round(originalSize / 5000), 600000));

  let args;
  if (mode === 'lossless') {
    // 무손실: 이미지 해상도/품질 유지, 스트림 재압축 + 중복 객체 제거만 수행
    args = [
      '-dNOPAUSE', '-dBATCH', '-dSAFER',
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.5',       // 오브젝트 스트림 허용 (1.5+)
      '-dCompressPages=true',
      // 이미지 다운샘플링 완전 비활성화
      '-dDownsampleColorImages=false',
      '-dDownsampleGrayImages=false',
      '-dDownsampleMonoImages=false',
      // 색상 공간 변환 안 함
      '-dColorConversionStrategy=/LeaveColorUnchanged',
      '-dAutoFilterColorImages=false',
      '-dAutoFilterGrayImages=false',
      // 무손실 Flate(zlib) 압축 적용
      '-dColorImageFilter=/FlateEncode',
      '-dGrayImageFilter=/FlateEncode',
      '-dMonoImageFilter=/CCITTFaxEncode',
      // 폰트 임베딩 유지
      '-dEmbedAllFonts=true',
      '-dSubsetFonts=true',
      `-sOutputFile=${gsOutput}`,
      gsInput
    ];
  } else {
    // 손실: dPDFSETTINGS 프리셋 (이미지 다운샘플링 포함)
    const validQualities = ['screen', 'ebook', 'printer', 'prepress'];
    if (!validQualities.includes(quality)) {
      throw new Error(`잘못된 품질 옵션: ${quality}`);
    }
    args = [
      '-dNOPAUSE', '-dBATCH', '-dSAFER',
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.4',
      `-dPDFSETTINGS=/${quality}`,
      `-sOutputFile=${gsOutput}`,
      gsInput
    ];
  }

  return new Promise((resolve, reject) => {
    execFile(gsPath, args, { timeout }, (error) => {
      if (error) {
        try { fs.unlinkSync(outputPath); } catch {}
        return reject(new Error(`Ghostscript 압축 실패: ${error.message}`));
      }

      try {
        const compressedSize = fs.statSync(outputPath).size;
        resolve({
          outputId,
          filename: 'compressed.pdf',
          originalSize,
          compressedSize
        });
      } catch (readErr) {
        reject(new Error(`압축 결과 파일 읽기 실패: ${readErr.message}`));
      }
    });
  });
}

module.exports = { split, merge, extract, rotate, reorder, compress };
