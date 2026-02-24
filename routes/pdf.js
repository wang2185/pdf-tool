const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const pdfService = require('../services/pdfService');
const ocrService = require('../services/ocrService');

const router = express.Router();

const uploadsDir = path.join(__dirname, '..', 'uploads');
const outputDir = path.join(__dirname, '..', 'output');

// === 작업 진행률 추적 시스템 ===
const jobs = new Map(); // jobId → { status, progress, result, error, listeners }

function createJob() {
  const jobId = uuidv4();
  jobs.set(jobId, {
    status: 'running',    // 'running' | 'completed' | 'error'
    progress: { current: 0, total: 0, page: 0, phase: 'init' },
    result: null,
    error: null,
    listeners: new Set()  // SSE response 객체들
  });
  return jobId;
}

function updateJobProgress(jobId, progress) {
  const job = jobs.get(jobId);
  if (!job) return;
  job.progress = progress;
  // 모든 SSE 리스너에게 전송
  for (const res of job.listeners) {
    try {
      res.write(`data: ${JSON.stringify({ type: 'progress', ...progress })}\n\n`);
    } catch { /* listener disconnected */ }
  }
}

function completeJob(jobId, result) {
  const job = jobs.get(jobId);
  if (!job) return;
  job.status = 'completed';
  job.result = result;
  for (const res of job.listeners) {
    try {
      res.write(`data: ${JSON.stringify({ type: 'complete', result })}\n\n`);
      res.end();
    } catch { /* listener disconnected */ }
  }
  job.listeners.clear();
  // 10분 후 정리
  setTimeout(() => jobs.delete(jobId), 10 * 60 * 1000);
}

function failJob(jobId, error) {
  const job = jobs.get(jobId);
  if (!job) return;
  job.status = 'error';
  job.error = error;
  for (const res of job.listeners) {
    try {
      res.write(`data: ${JSON.stringify({ type: 'error', error })}\n\n`);
      res.end();
    } catch { /* listener disconnected */ }
  }
  job.listeners.clear();
  setTimeout(() => jobs.delete(jobId), 5 * 60 * 1000);
}

// SSE 진행률 스트리밍 엔드포인트
router.get('/progress/:jobId', (req, res) => {
  const jobId = req.params.jobId;
  const job = jobs.get(jobId);

  if (!job) {
    return res.status(404).json({ error: '작업을 찾을 수 없습니다.' });
  }

  // SSE 헤더 설정
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  // 타임아웃 비활성화
  req.setTimeout(0);
  res.setTimeout(0);
  if (req.socket) req.socket.setTimeout(0);

  res.flushHeaders();

  // 이미 완료된 작업
  if (job.status === 'completed') {
    res.write(`data: ${JSON.stringify({ type: 'complete', result: job.result })}\n\n`);
    res.end();
    return;
  }

  if (job.status === 'error') {
    res.write(`data: ${JSON.stringify({ type: 'error', error: job.error })}\n\n`);
    res.end();
    return;
  }

  // 현재 진행률 즉시 전송
  res.write(`data: ${JSON.stringify({ type: 'progress', ...job.progress })}\n\n`);

  // 리스너 등록
  job.listeners.add(res);

  // 연결 종료 시 정리
  req.on('close', () => {
    job.listeners.delete(res);
  });
});

// Multer 설정
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, uuidv4() + ext);
  }
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('PDF 파일만 업로드할 수 있습니다.'));
    }
  },
  limits: { fileSize: Infinity } // 제한 없음
});

// POST /api/pdf/upload - 단일 또는 다중 PDF 업로드
router.post('/upload', upload.array('files', 20), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: '파일을 선택해주세요.' });
  }

  const fileInfos = req.files.map(f => {
    // multer v2는 originalname을 latin1로 디코딩하므로 UTF-8로 복원
    const originalName = Buffer.from(f.originalname, 'latin1').toString('utf8');
    return {
      fileId: path.basename(f.filename, path.extname(f.filename)),
      originalName,
      filename: f.filename,
      size: f.size
    };
  });

  res.json({ files: fileInfos });
});

// GET /api/pdf/file/:fileId - 원본 PDF 제공 (미리보기용)
router.get('/file/:fileId', (req, res) => {
  const fileId = req.params.fileId;
  // fileId에 확장자가 없으면 .pdf 추가
  const filename = fileId.endsWith('.pdf') ? fileId : fileId + '.pdf';
  const filePath = path.join(uploadsDir, filename);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.sendFile(filePath);
});

// POST /api/pdf/split
router.post('/split', async (req, res) => {
  try {
    const { fileId, useOcrFilename, lang, filenameMode, filenamePattern, filenameLineNumber, groupSize } = req.body;
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    let result;
    if (useOcrFilename) {
      result = await ocrService.ocrSplit(filePath, {
        lang: lang || 'kor+eng',
        filenameMode: filenameMode || 'first_line',
        filenamePattern: filenamePattern || undefined,
        filenameLineNumber: parseInt(filenameLineNumber) || 1
      });
    } else {
      result = await pdfService.split(filePath, parseInt(groupSize) || 1);
    }
    res.json(result);
  } catch (err) {
    console.error('Split error:', err);
    res.status(500).json({ error: '분할 중 오류가 발생했습니다.' });
  }
});

// POST /api/pdf/merge
router.post('/merge', async (req, res) => {
  try {
    const { fileIds } = req.body; // array of fileIds
    const filePaths = fileIds.map(id => path.join(uploadsDir, id + '.pdf'));

    for (const fp of filePaths) {
      if (!fs.existsSync(fp)) {
        return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
      }
    }

    const result = await pdfService.merge(filePaths);
    res.json(result);
  } catch (err) {
    console.error('Merge error:', err);
    res.status(500).json({ error: '병합 중 오류가 발생했습니다.' });
  }
});

// POST /api/pdf/extract
router.post('/extract', async (req, res) => {
  try {
    const { fileId, pages } = req.body; // pages: [1, 3, 5]
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    const result = await pdfService.extract(filePath, pages);
    res.json(result);
  } catch (err) {
    console.error('Extract error:', err);
    res.status(500).json({ error: '추출 중 오류가 발생했습니다.' });
  }
});

// POST /api/pdf/rotate
router.post('/rotate', async (req, res) => {
  try {
    const { fileId, rotations } = req.body; // rotations: [{page:1, angle:90}, ...]
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    const result = await pdfService.rotate(filePath, rotations);
    res.json(result);
  } catch (err) {
    console.error('Rotate error:', err);
    res.status(500).json({ error: '회전 중 오류가 발생했습니다.' });
  }
});

// POST /api/pdf/reorder
router.post('/reorder', async (req, res) => {
  try {
    const { fileId, order } = req.body; // order: [3, 1, 2, 4]
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    const result = await pdfService.reorder(filePath, order);
    res.json(result);
  } catch (err) {
    console.error('Reorder error:', err);
    res.status(500).json({ error: '재정렬 중 오류가 발생했습니다.' });
  }
});

// POST /api/pdf/ocr-extract - OCR 기반 페이지 추출
router.post('/ocr-extract', async (req, res) => {
  // 타임아웃 비활성화 (대용량 PDF OCR용)
  req.setTimeout(0);
  res.setTimeout(0);
  if (req.socket) req.socket.setTimeout(0);

  try {
    const { fileId, keyword, matchMode, logicMode, useRegex, caseSensitive, lang } = req.body;
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    if (!keyword || keyword.trim().length === 0) {
      return res.status(400).json({ error: '검색할 키워드를 입력해주세요.' });
    }

    const result = await ocrService.ocrExtract(filePath, {
      keyword,
      matchMode: matchMode || 'include',
      logicMode: logicMode || 'or',
      useRegex: useRegex || false,
      caseSensitive: caseSensitive || false,
      lang: lang || 'kor+eng'
    });

    if (!result.outputId) {
      return res.json({
        outputId: null,
        filename: null,
        matchedPages: [],
        ocrResults: result.ocrResults,
        message: '조건에 맞는 페이지가 없습니다.'
      });
    }

    res.json(result);
  } catch (err) {
    console.error('OCR Extract error:', err);
    res.status(500).json({ error: 'OCR 추출 중 오류가 발생했습니다: ' + err.message });
  }
});

// POST /api/pdf/ocr-region - 단일 페이지 영역 OCR
router.post('/ocr-region', async (req, res) => {
  try {
    const { fileId, pageNum, region, lang } = req.body;
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    if (!region || typeof region.x !== 'number' || typeof region.y !== 'number' ||
        typeof region.width !== 'number' || typeof region.height !== 'number') {
      return res.status(400).json({ error: '유효한 영역(region)을 지정해주세요.' });
    }

    const result = await ocrService.ocrPageRegion(
      filePath,
      parseInt(pageNum) || 1,
      region,
      lang || 'kor+eng'
    );

    res.json(result);
  } catch (err) {
    console.error('OCR Region error:', err);
    res.status(500).json({ error: '영역 OCR 중 오류: ' + err.message });
  }
});

// POST /api/pdf/excel-region-preview - 샘플 영역 OCR + Excel 매칭 미리보기
router.post('/excel-region-preview', async (req, res) => {
  try {
    const { fileId, excelData, region, samplePages, lang } = req.body;
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    if (!excelData || !excelData.rows || excelData.rows.length === 0) {
      return res.status(400).json({ error: 'Excel 데이터가 비어있습니다.' });
    }

    if (!region) {
      return res.status(400).json({ error: '영역(region)을 지정해주세요.' });
    }

    const result = await ocrService.excelRegionPreview(
      filePath,
      excelData,
      region,
      {
        defaultCount: parseInt(req.body.defaultCount) || 1,
        lang: lang || 'kor+eng',
        samplePages: parseInt(samplePages) || 3
      }
    );

    res.json(result);
  } catch (err) {
    console.error('Excel Region Preview error:', err);
    res.status(500).json({ error: 'Excel 영역 미리보기 오류: ' + err.message });
  }
});

// POST /api/pdf/excel-region-extract - 전체 영역 OCR + Excel 매칭 추출 (기존 동기)
router.post('/excel-region-extract', async (req, res) => {
  // 타임아웃 비활성화 (대용량 PDF OCR용)
  req.setTimeout(0);
  res.setTimeout(0);
  if (req.socket) req.socket.setTimeout(0);

  try {
    const { fileId, excelData, region, defaultCount, lang, outputMode } = req.body;
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    if (!excelData || !excelData.rows || excelData.rows.length === 0) {
      return res.status(400).json({ error: 'Excel 데이터가 비어있습니다.' });
    }

    if (!region) {
      return res.status(400).json({ error: '영역(region)을 지정해주세요.' });
    }

    const result = await ocrService.excelRegionExtract(
      filePath,
      excelData,
      region,
      {
        defaultCount: parseInt(defaultCount) || 1,
        lang: lang || 'kor+eng',
        outputMode: outputMode || 'zip'
      }
    );

    res.json(result);
  } catch (err) {
    console.error('Excel Region Extract error:', err);
    res.status(500).json({ error: 'Excel 영역 추출 오류: ' + err.message });
  }
});

// POST /api/pdf/excel-region-extract-start - 비동기 작업 시작 (진행률 지원)
router.post('/excel-region-extract-start', (req, res) => {
  const { fileId, excelData, region, defaultCount, lang, outputMode } = req.body;
  const filePath = path.join(uploadsDir, fileId + '.pdf');

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  }

  if (!excelData || !excelData.rows || excelData.rows.length === 0) {
    return res.status(400).json({ error: 'Excel 데이터가 비어있습니다.' });
  }

  if (!region) {
    return res.status(400).json({ error: '영역(region)을 지정해주세요.' });
  }

  const jobId = createJob();

  // 비동기로 작업 시작 (응답은 즉시 반환)
  ocrService.excelRegionExtract(
    filePath,
    excelData,
    region,
    {
      defaultCount: parseInt(defaultCount) || 1,
      lang: lang || 'kor+eng',
      outputMode: outputMode || 'zip'
    },
    (progress) => updateJobProgress(jobId, progress)
  ).then(result => {
    completeJob(jobId, result);
  }).catch(err => {
    console.error('Excel Region Extract (async) error:', err);
    failJob(jobId, 'Excel 영역 추출 오류: ' + err.message);
  });

  res.json({ jobId });
});

// POST /api/pdf/excel-preview - Excel 조건부 추출 샘플 미리보기
// PDF 첫 N페이지만 OCR + Excel 파싱 후 매칭 결과 미리보기
const previewUpload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const allowed = ['application/pdf',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel'];
    if (allowed.includes(file.mimetype) ||
        file.originalname.match(/\.(pdf|xlsx|xls)$/i)) {
      cb(null, true);
    } else {
      cb(new Error('PDF 또는 Excel 파일만 업로드할 수 있습니다.'));
    }
  },
  limits: { fileSize: Infinity }
});

router.post('/excel-preview',
  previewUpload.fields([
    { name: 'pdf', maxCount: 1 },
    { name: 'excel', maxCount: 1 }
  ]),
  async (req, res) => {
    try {
      if (!req.files) return res.status(400).json({ error: '파일이 업로드되지 않았습니다.' });
      const pdfFile = req.files['pdf'] && req.files['pdf'][0];
      const excelFile = req.files['excel'] && req.files['excel'][0];

      if (!pdfFile) return res.status(400).json({ error: 'PDF 파일을 업로드해주세요.' });
      if (!excelFile) return res.status(400).json({ error: 'Excel 파일을 업로드해주세요.' });

      const { keywordColumn, countColumn, filenameColumn, defaultCount, lang, samplePages } = req.body;

      const result = await ocrService.excelSamplePreview(
        pdfFile.path,
        excelFile.path,
        {
          keywordColumn: keywordColumn || undefined,
          countColumn: countColumn || undefined,
          filenameColumn: filenameColumn || undefined,
          defaultCount: parseInt(defaultCount) || 1,
          lang: lang || 'kor+eng',
          samplePages: parseInt(samplePages) || 3
        }
      );

      res.json(result);
    } catch (err) {
      console.error('Excel Preview error:', err);
      res.status(500).json({ error: 'Excel 미리보기 중 오류: ' + err.message });
    }
  }
);

// POST /api/pdf/excel-extract - Excel 조건부 OCR 추출
// PDF + Excel 파일을 함께 업로드, Excel의 키워드로 매칭되는 페이지 추출
const excelUpload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const allowed = ['application/pdf',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel'];
    if (allowed.includes(file.mimetype) ||
        file.originalname.match(/\.(pdf|xlsx|xls)$/i)) {
      cb(null, true);
    } else {
      cb(new Error('PDF 또는 Excel 파일만 업로드할 수 있습니다.'));
    }
  },
  limits: { fileSize: Infinity }
});

router.post('/excel-extract',
  excelUpload.fields([
    { name: 'pdf', maxCount: 1 },
    { name: 'excel', maxCount: 1 }
  ]),
  async (req, res) => {
    // 타임아웃 비활성화
    req.setTimeout(0);
    res.setTimeout(0);
    if (req.socket) req.socket.setTimeout(0);

    try {
      if (!req.files) return res.status(400).json({ error: '파일이 업로드되지 않았습니다.' });
      const pdfFile = req.files['pdf'] && req.files['pdf'][0];
      const excelFile = req.files['excel'] && req.files['excel'][0];

      if (!pdfFile) return res.status(400).json({ error: 'PDF 파일을 업로드해주세요.' });
      if (!excelFile) return res.status(400).json({ error: 'Excel 파일을 업로드해주세요.' });

      const { keywordColumn, countColumn, filenameColumn, defaultCount, lang, outputMode } = req.body;

      const result = await ocrService.excelConditionalExtract(
        pdfFile.path,
        excelFile.path,
        {
          keywordColumn: keywordColumn || undefined,
          countColumn: countColumn || undefined,
          filenameColumn: filenameColumn || undefined,
          defaultCount: parseInt(defaultCount) || 1,
          lang: lang || 'kor+eng',
          outputMode: outputMode || 'zip'
        }
      );

      res.json(result);
    } catch (err) {
      console.error('Excel Extract error:', err);
      res.status(500).json({ error: 'Excel 조건부 추출 중 오류: ' + err.message });
    }
  }
);

// POST /api/pdf/excel-extract-start - 비동기 Excel 추출 (진행률 지원)
router.post('/excel-extract-start',
  excelUpload.fields([
    { name: 'pdf', maxCount: 1 },
    { name: 'excel', maxCount: 1 }
  ]),
  (req, res) => {
    if (!req.files) return res.status(400).json({ error: '파일이 업로드되지 않았습니다.' });
    const pdfFile = req.files['pdf'] && req.files['pdf'][0];
    const excelFile = req.files['excel'] && req.files['excel'][0];

    if (!pdfFile) return res.status(400).json({ error: 'PDF 파일을 업로드해주세요.' });
    if (!excelFile) return res.status(400).json({ error: 'Excel 파일을 업로드해주세요.' });

    const { keywordColumn, countColumn, filenameColumn, defaultCount, lang, outputMode } = req.body;

    const jobId = createJob();

    ocrService.excelConditionalExtract(
      pdfFile.path,
      excelFile.path,
      {
        keywordColumn: keywordColumn || undefined,
        countColumn: countColumn || undefined,
        filenameColumn: filenameColumn || undefined,
        defaultCount: parseInt(defaultCount) || 1,
        lang: lang || 'kor+eng',
        outputMode: outputMode || 'zip'
      },
      (progress) => updateJobProgress(jobId, progress)
    ).then(result => {
      completeJob(jobId, result);
    }).catch(err => {
      console.error('Excel Extract (async) error:', err);
      failJob(jobId, 'Excel 조건부 추출 중 오류: ' + err.message);
    });

    res.json({ jobId });
  }
);

// POST /api/pdf/compress
router.post('/compress', async (req, res) => {
  try {
    const { fileId, mode, quality } = req.body;
    const filePath = path.join(uploadsDir, fileId + '.pdf');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
    }

    const result = await pdfService.compress(filePath, mode || 'lossless', quality || 'ebook');
    res.json(result);
  } catch (err) {
    console.error('Compress error:', err);
    res.status(500).json({ error: '압축 중 오류가 발생했습니다: ' + err.message });
  }
});

// GET /api/pdf/download/:outputId
router.get('/download/:outputId', (req, res) => {
  const outputId = req.params.outputId;
  const filePath = path.join(outputDir, outputId);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  }

  const ext = path.extname(outputId).toLowerCase();
  if (ext === '.zip') {
    res.setHeader('Content-Type', 'application/zip');
  } else {
    res.setHeader('Content-Type', 'application/pdf');
  }

  res.download(filePath);
});

module.exports = router;
