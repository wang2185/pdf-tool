/**
 * API 래퍼 - 서버와의 통신
 */
const API = {
  /**
   * PDF 파일 업로드 (진행률 표시 지원)
   * @param {FileList|File[]} files
   * @param {Function} onProgress - (percent: number, loaded: number, total: number) => void
   * @returns {Promise<{files: Array}>}
   */
  upload(files, onProgress) {
    return new Promise((resolve, reject) => {
      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file);
      }

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/pdf/upload');

      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable && onProgress) {
          const percent = Math.round((e.loaded / e.total) * 100);
          onProgress(percent, e.loaded, e.total);
        }
      });

      xhr.addEventListener('load', () => {
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);
          } else {
            reject(new Error(data.error || '업로드 실패'));
          }
        } catch {
          reject(new Error('서버 응답 파싱 실패'));
        }
      });

      xhr.addEventListener('error', () => reject(new Error('네트워크 오류')));
      xhr.addEventListener('abort', () => reject(new Error('업로드 취소됨')));

      xhr.send(formData);
    });
  },

  /**
   * 원본 PDF URL 반환
   * @param {string} fileId
   * @returns {string}
   */
  getFileUrl(fileId) {
    return `/api/pdf/file/${fileId}`;
  },

  /**
   * PDF 분할
   * @param {string} fileId
   * @param {object} [options] - OCR 파일명 옵션
   * @returns {Promise<{outputId: string, filename: string}>}
   */
  async split(fileId, options = {}) {
    const res = await fetch('/api/pdf/split', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, ...options })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '분할 실패');
    }

    return res.json();
  },

  /**
   * PDF 병합
   * @param {string[]} fileIds
   * @returns {Promise<{outputId: string, filename: string}>}
   */
  async merge(fileIds) {
    const res = await fetch('/api/pdf/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '병합 실패');
    }

    return res.json();
  },

  /**
   * 페이지 추출
   * @param {string} fileId
   * @param {number[]} pages - 1-indexed
   * @returns {Promise<{outputId: string, filename: string}>}
   */
  async extract(fileId, pages) {
    const res = await fetch('/api/pdf/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, pages })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '추출 실패');
    }

    return res.json();
  },

  /**
   * 페이지 회전
   * @param {string} fileId
   * @param {Array<{page: number, angle: number}>} rotations
   * @returns {Promise<{outputId: string, filename: string}>}
   */
  async rotate(fileId, rotations) {
    const res = await fetch('/api/pdf/rotate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, rotations })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '회전 실패');
    }

    return res.json();
  },

  /**
   * 페이지 재정렬
   * @param {string} fileId
   * @param {number[]} order - 1-indexed
   * @returns {Promise<{outputId: string, filename: string}>}
   */
  async reorder(fileId, order) {
    const res = await fetch('/api/pdf/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, order })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '재정렬 실패');
    }

    return res.json();
  },

  /**
   * OCR 추출
   * @param {string} fileId
   * @param {string} keyword
   * @param {string} matchMode - 'include' or 'exclude'
   * @param {string} logicMode - 'and' or 'or'
   * @param {boolean} useRegex
   * @param {boolean} caseSensitive
   * @param {string} lang
   * @returns {Promise<{outputId: string, filename: string, matchedPages: number[], ocrResults: Array}>}
   */
  async ocrExtract(fileId, keyword, matchMode, logicMode, useRegex, caseSensitive, lang) {
    const res = await fetch('/api/pdf/ocr-extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, keyword, matchMode, logicMode, useRegex, caseSensitive, lang })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'OCR 추출 실패');
    }

    return res.json();
  },

  /**
   * Excel 샘플 미리보기
   * @param {File} pdfFile
   * @param {File} excelFile
   * @param {object} options
   * @param {Function} onProgress
   * @returns {Promise}
   */
  excelPreview(pdfFile, excelFile, options, onProgress) {
    return new Promise((resolve, reject) => {
      const formData = new FormData();
      formData.append('pdf', pdfFile);
      formData.append('excel', excelFile);
      if (options.keywordColumn) formData.append('keywordColumn', options.keywordColumn);
      if (options.countColumn) formData.append('countColumn', options.countColumn);
      if (options.filenameColumn) formData.append('filenameColumn', options.filenameColumn);
      formData.append('defaultCount', String(options.defaultCount || 1));
      formData.append('lang', options.lang || 'kor+eng');
      formData.append('samplePages', String(options.samplePages || 3));

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/pdf/excel-preview');

      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable && onProgress) {
          const percent = Math.round((e.loaded / e.total) * 100);
          onProgress(percent, e.loaded, e.total);
        }
      });

      xhr.addEventListener('load', () => {
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);
          } else {
            reject(new Error(data.error || '미리보기 실패'));
          }
        } catch {
          reject(new Error('서버 응답 파싱 실패'));
        }
      });

      xhr.addEventListener('error', () => reject(new Error('네트워크 오류')));
      xhr.send(formData);
    });
  },

  /**
   * Excel 조건부 OCR 추출
   * @param {File} pdfFile
   * @param {File} excelFile
   * @param {object} options
   * @param {Function} onProgress
   * @returns {Promise}
   */
  excelExtract(pdfFile, excelFile, options, onProgress) {
    return new Promise((resolve, reject) => {
      const formData = new FormData();
      formData.append('pdf', pdfFile);
      formData.append('excel', excelFile);
      if (options.keywordColumn) formData.append('keywordColumn', options.keywordColumn);
      if (options.countColumn) formData.append('countColumn', options.countColumn);
      if (options.filenameColumn) formData.append('filenameColumn', options.filenameColumn);
      formData.append('defaultCount', String(options.defaultCount || 1));
      formData.append('lang', options.lang || 'kor+eng');
      formData.append('outputMode', options.outputMode || 'zip');

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/pdf/excel-extract');

      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable && onProgress) {
          const percent = Math.round((e.loaded / e.total) * 100);
          onProgress(percent, e.loaded, e.total);
        }
      });

      xhr.addEventListener('load', () => {
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);
          } else {
            reject(new Error(data.error || 'Excel 추출 실패'));
          }
        } catch {
          reject(new Error('서버 응답 파싱 실패'));
        }
      });

      xhr.addEventListener('error', () => reject(new Error('네트워크 오류')));
      xhr.send(formData);
    });
  },

  /**
   * 단일 페이지 영역 OCR
   * @param {string} fileId
   * @param {number} pageNum
   * @param {object} region - { x, y, width, height }
   * @param {string} lang
   * @returns {Promise<{text: string, confidence: number}>}
   */
  async ocrRegion(fileId, pageNum, region, lang) {
    const res = await fetch('/api/pdf/ocr-region', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, pageNum, region, lang })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '영역 OCR 실패');
    }

    return res.json();
  },

  /**
   * 샘플 영역 OCR + Excel 매칭 미리보기
   * @param {string} fileId
   * @param {object} excelData - { headers, rows, keywordColumn, filenameColumn, countColumn }
   * @param {object} region
   * @param {object} options - { defaultCount, lang, samplePages }
   * @returns {Promise<object>}
   */
  async excelRegionPreview(fileId, excelData, region, options = {}) {
    const res = await fetch('/api/pdf/excel-region-preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId,
        excelData,
        region,
        defaultCount: options.defaultCount || 1,
        lang: options.lang || 'kor+eng',
        samplePages: options.samplePages || 3
      })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '영역 미리보기 실패');
    }

    return res.json();
  },

  /**
   * 전체 영역 OCR + Excel 매칭 추출
   * @param {string} fileId
   * @param {object} excelData
   * @param {object} region
   * @param {object} options - { defaultCount, lang, outputMode }
   * @returns {Promise<object>}
   */
  async excelRegionExtract(fileId, excelData, region, options = {}) {
    const res = await fetch('/api/pdf/excel-region-extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId,
        excelData,
        region,
        defaultCount: options.defaultCount || 1,
        lang: options.lang || 'kor+eng',
        outputMode: options.outputMode || 'zip'
      })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '영역 추출 실패');
    }

    return res.json();
  },

  /**
   * 전체 영역 OCR + Excel 매칭 추출 (비동기, 진행률 지원)
   * @param {string} fileId
   * @param {object} excelData
   * @param {object} region
   * @param {object} options
   * @param {Function} onProgress - ({ current, total, page, phase }) => void
   * @returns {Promise<object>}
   */
  excelRegionExtractWithProgress(fileId, excelData, region, options = {}, onProgress = null) {
    return new Promise(async (resolve, reject) => {
      try {
        // 1단계: 작업 시작 → jobId 반환
        const startRes = await fetch('/api/pdf/excel-region-extract-start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileId,
            excelData,
            region,
            defaultCount: options.defaultCount || 1,
            lang: options.lang || 'kor+eng',
            outputMode: options.outputMode || 'zip'
          })
        });

        if (!startRes.ok) {
          const err = await startRes.json();
          throw new Error(err.error || '추출 시작 실패');
        }

        const { jobId } = await startRes.json();

        // 2단계: SSE로 진행률 수신
        const eventSource = new EventSource(`/api/pdf/progress/${jobId}`);

        eventSource.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);

            if (data.type === 'progress' && onProgress) {
              onProgress(data);
            } else if (data.type === 'complete') {
              eventSource.close();
              resolve(data.result);
            } else if (data.type === 'error') {
              eventSource.close();
              reject(new Error(data.error));
            }
          } catch (e) {
            console.error('SSE 메시지 파싱 오류:', e);
          }
        };

        eventSource.onerror = () => {
          eventSource.close();
          reject(new Error('진행률 연결이 끊어졌습니다.'));
        };
      } catch (err) {
        reject(err);
      }
    });
  },

  /**
   * Excel 조건부 OCR 추출 (비동기, 진행률 지원)
   * @param {File} pdfFile
   * @param {File} excelFile
   * @param {object} options
   * @param {Function} onProgress
   * @returns {Promise<object>}
   */
  excelExtractWithProgress(pdfFile, excelFile, options = {}, onProgress = null) {
    return new Promise(async (resolve, reject) => {
      try {
        // 1단계: 파일 업로드 + 작업 시작
        const formData = new FormData();
        formData.append('pdf', pdfFile);
        formData.append('excel', excelFile);
        if (options.keywordColumn) formData.append('keywordColumn', options.keywordColumn);
        if (options.countColumn) formData.append('countColumn', options.countColumn);
        if (options.filenameColumn) formData.append('filenameColumn', options.filenameColumn);
        formData.append('defaultCount', String(options.defaultCount || 1));
        formData.append('lang', options.lang || 'kor+eng');
        formData.append('outputMode', options.outputMode || 'zip');

        const startRes = await fetch('/api/pdf/excel-extract-start', {
          method: 'POST',
          body: formData
        });

        if (!startRes.ok) {
          const err = await startRes.json();
          throw new Error(err.error || '추출 시작 실패');
        }

        const { jobId } = await startRes.json();

        // 2단계: SSE로 진행률 수신
        const eventSource = new EventSource(`/api/pdf/progress/${jobId}`);

        eventSource.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);

            if (data.type === 'progress' && onProgress) {
              onProgress(data);
            } else if (data.type === 'complete') {
              eventSource.close();
              resolve(data.result);
            } else if (data.type === 'error') {
              eventSource.close();
              reject(new Error(data.error));
            }
          } catch (e) {
            console.error('SSE 메시지 파싱 오류:', e);
          }
        };

        eventSource.onerror = () => {
          eventSource.close();
          reject(new Error('진행률 연결이 끊어졌습니다.'));
        };
      } catch (err) {
        reject(err);
      }
    });
  },

  /**
   * PDF 압축
   * @param {string} fileId
   * @param {string} mode - 'lossless' | 'lossy'
   * @param {string} quality - lossy 전용: 'screen' | 'ebook' | 'printer' | 'prepress'
   * @returns {Promise<{outputId: string, filename: string, originalSize: number, compressedSize: number}>}
   */
  async compress(fileId, mode, quality) {
    const res = await fetch('/api/pdf/compress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, mode, quality })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || '압축 실패');
    }

    return res.json();
  },

  /**
   * 다운로드 URL 반환
   * @param {string} outputId
   * @returns {string}
   */
  getDownloadUrl(outputId) {
    return `/api/pdf/download/${outputId}`;
  }
};
