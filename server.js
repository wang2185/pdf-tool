const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3001;

// Ensure upload/output directories exist
const uploadsDir = path.join(__dirname, 'uploads');
const outputDir = path.join(__dirname, 'output');
fs.mkdirSync(uploadsDir, { recursive: true });
fs.mkdirSync(outputDir, { recursive: true });

// Middleware
app.use(express.json({ limit: '10gb' }));
app.use(express.urlencoded({ limit: '10gb', extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Routes
const pdfRoutes = require('./routes/pdf');
app.use('/api/pdf', pdfRoutes);

// Cleanup old temp files every 30 minutes
const TEMP_MAX_AGE_MS = 30 * 60 * 1000;
setInterval(() => {
  [uploadsDir, outputDir].forEach(dir => {
    fs.readdir(dir, (err, files) => {
      if (err) return;
      files.forEach(file => {
        const filePath = path.join(dir, file);
        fs.stat(filePath, (err, stats) => {
          if (err) return;
          if (Date.now() - stats.mtimeMs > TEMP_MAX_AGE_MS) {
            fs.unlink(filePath, () => {});
          }
        });
      });
    });
  });
}, TEMP_MAX_AGE_MS);

// 미처리 예외 핸들링 (서버 크래시 방지)
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});

// 모든 에러를 JSON으로 반환 (HTML 에러 페이지 방지)
app.use((err, req, res, next) => {
  console.error('Express error:', err.message);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.message || '서버 내부 오류' });
});

const server = app.listen(PORT, () => {
  console.log(`PDF Tool 서버가 http://localhost:${PORT} 에서 실행 중입니다.`);
});

// 대용량 PDF OCR 작업을 위한 서버 타임아웃 비활성화
server.timeout = 0;
server.keepAliveTimeout = 0;
server.headersTimeout = 0;
