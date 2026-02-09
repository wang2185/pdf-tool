const { PDFDocument, degrees } = require('pdf-lib');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const { v4: uuidv4 } = require('uuid');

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

module.exports = { split, merge, extract, rotate, reorder };
