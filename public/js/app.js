/**
 * 메인 앱 컨트롤러
 */
document.addEventListener('DOMContentLoaded', () => {
  // State
  const state = {
    uploadedFiles: [],   // [{fileId, originalName, filename, size}]
    currentAction: null, // 'split' | 'merge' | 'extract' | 'rotate' | 'reorder' | 'ocr-extract'
    activeFileId: null,  // 현재 작업 중인 파일 ID
    pageCount: 0
  };

  // DOM References
  const uploadSection = document.getElementById('upload-section');
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-input');
  const fileSelectBtn = document.getElementById('file-select-btn');
  const uploadedFilesDiv = document.getElementById('uploaded-files');
  const fileListUl = document.getElementById('file-list-ul');

  const actionSection = document.getElementById('action-section');
  const actionCards = document.querySelectorAll('.action-card');

  const workspaceSection = document.getElementById('workspace-section');
  const workspaceTitle = document.getElementById('workspace-title');
  const pageThumbnails = document.getElementById('page-thumbnails');
  const actionControls = document.getElementById('action-controls');
  const ocrControls = document.getElementById('ocr-controls');

  const executeBtn = document.getElementById('execute-btn');
  const backBtn = document.getElementById('back-btn');

  const loadingOverlay = document.getElementById('loading-overlay');
  const resultSection = document.getElementById('result-section');
  const resultMessage = document.getElementById('result-message');
  const downloadLink = document.getElementById('download-link');
  const resetBtn = document.getElementById('reset-btn');

  // === 파일 업로드 ===

  // 드롭존 초기화
  DragDrop.initFileDropZone(dropZone, handleFiles);

  // 파일 선택 버튼
  fileSelectBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });

  dropZone.addEventListener('click', () => {
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) {
      handleFiles(Array.from(fileInput.files));
      fileInput.value = '';
    }
  });

  async function handleFiles(files) {
    showLoading('업로드 중...', true);
    try {
      const result = await API.upload(files, (percent, loaded, total) => {
        updateProgress(percent, loaded, total);
      });
      state.uploadedFiles.push(...result.files);
      renderFileList();
      showActionSection();
    } catch (err) {
      alert(err.message);
    } finally {
      hideLoading();
    }
  }

  function renderFileList() {
    if (state.uploadedFiles.length === 0) {
      uploadedFilesDiv.style.display = 'none';
      return;
    }

    uploadedFilesDiv.style.display = 'block';
    fileListUl.innerHTML = '';

    state.uploadedFiles.forEach((f, idx) => {
      const li = document.createElement('li');

      const nameSpan = document.createElement('span');
      nameSpan.className = 'file-name';
      nameSpan.textContent = f.originalName;

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'file-size';
      sizeSpan.textContent = formatSize(f.size);

      const removeBtn = document.createElement('button');
      removeBtn.className = 'file-remove';
      removeBtn.textContent = '\u00D7';
      removeBtn.addEventListener('click', () => {
        state.uploadedFiles.splice(idx, 1);
        renderFileList();
        if (state.uploadedFiles.length === 0) {
          actionSection.style.display = 'none';
        }
      });

      li.appendChild(nameSpan);
      li.appendChild(sizeSpan);
      li.appendChild(removeBtn);
      fileListUl.appendChild(li);
    });
  }

  function showActionSection() {
    actionSection.style.display = 'block';
  }

  // === 작업 선택 ===
  actionCards.forEach(card => {
    card.addEventListener('click', () => {
      const action = card.dataset.action;
      state.currentAction = action;
      openWorkspace(action);
    });
  });

  async function openWorkspace(action) {
    actionSection.style.display = 'none';
    uploadSection.style.display = 'none';
    workspaceSection.style.display = 'block';
    resultSection.style.display = 'none';
    ocrControls.style.display = 'none';
    document.getElementById('excel-controls').style.display = 'none';
    pageThumbnails.style.display = 'grid';
    executeBtn.style.display = '';
    actionControls.innerHTML = '';

    const titles = {
      split: '분할 - 각 페이지를 개별 PDF로',
      merge: '병합 - 여러 PDF를 하나로',
      extract: '추출 - 원하는 페이지 선택',
      rotate: '회전 - 페이지 회전',
      reorder: '재정렬 - 페이지 순서 변경',
      compress: '압축 - PDF 파일 크기 줄이기',
      'ocr-extract': 'OCR 추출 - 텍스트 조건으로 추출',
      'excel-extract': 'Excel 조건 추출 - Excel 행 기준 OCR 추출'
    };

    workspaceTitle.textContent = titles[action] || action;

    if (action === 'merge') {
      await setupMergeWorkspace();
    } else if (action === 'ocr-extract') {
      await setupOcrExtractWorkspace();
    } else if (action === 'excel-extract') {
      await setupExcelExtractWorkspace();
    } else {
      await setupSingleFileWorkspace(action);
    }
  }

  // === 단일 파일 워크스페이스 (split, extract, rotate, reorder) ===
  async function setupSingleFileWorkspace(action) {
    const file = state.uploadedFiles[0];
    if (!file) {
      alert('파일을 먼저 업로드해주세요.');
      goBack();
      return;
    }

    state.activeFileId = file.fileId;
    showLoading();

    try {
      if (action !== 'compress') {
        const url = API.getFileUrl(file.fileId);
        const options = {
          selectable: action === 'extract',
          rotatable: action === 'rotate',
          draggable: action === 'reorder'
        };

        state.pageCount = await PdfPreview.renderThumbnails(url, pageThumbnails, options);

        if (action === 'reorder') {
          DragDrop.initPageReorder(pageThumbnails);
        }
      }

      if (action === 'split') {
        actionControls.innerHTML = `
          <p style="text-align:center;color:var(--text-secondary);margin-bottom:1rem;">
            총 ${state.pageCount}페이지가 분할됩니다.</p>
          <div class="ocr-controls" style="padding:1rem;">
            <div class="ocr-form-row" style="margin-bottom:0.75rem;">
              <div class="ocr-form-group">
                <label for="split-group-size">그룹 크기 (페이지 수):</label>
                <select id="split-group-size">
                  <option value="1">1페이지 (기본)</option>
                  <option value="2">2페이지씩</option>
                  <option value="3">3페이지씩</option>
                  <option value="5">5페이지씩</option>
                  <option value="10">10페이지씩</option>
                  <option value="custom">직접 입력</option>
                </select>
              </div>
              <div class="ocr-form-group" id="split-custom-group-row" style="display:none;">
                <label for="split-custom-group">페이지 수:</label>
                <input type="number" id="split-custom-group" value="1" min="1" max="9999" style="width:80px;">
              </div>
            </div>
            <label class="ocr-checkbox-label" style="margin-bottom:0.75rem;">
              <input type="checkbox" id="split-ocr-filename"> OCR 텍스트로 파일명 생성
            </label>
            <div id="split-ocr-options" style="display:none;">
              <div class="ocr-form-row">
                <div class="ocr-form-group">
                  <label for="split-filename-mode">파일명 추출 방식:</label>
                  <select id="split-filename-mode">
                    <option value="first_line">첫 번째 줄</option>
                    <option value="line_number">지정 줄 번호</option>
                    <option value="regex">정규식 패턴</option>
                  </select>
                </div>
                <div class="ocr-form-group">
                  <label for="split-ocr-lang">OCR 언어:</label>
                  <select id="split-ocr-lang">
                    <option value="kor+eng">한국어 + 영어</option>
                    <option value="eng">영어만</option>
                    <option value="kor">한국어만</option>
                    <option value="jpn+eng">일본어 + 영어</option>
                  </select>
                </div>
              </div>
              <div class="ocr-form-row" id="split-line-number-row" style="display:none;">
                <div class="ocr-form-group">
                  <label for="split-line-number">줄 번호:</label>
                  <input type="number" id="split-line-number" value="1" min="1" max="100">
                </div>
              </div>
              <div class="ocr-form-row" id="split-regex-row" style="display:none;">
                <div class="ocr-form-group ocr-form-group-wide">
                  <label for="split-regex-pattern">정규식 패턴 (캡처 그룹 사용 가능):</label>
                  <input type="text" id="split-regex-pattern" placeholder="예: 제목[:\\s]*(.+)">
                </div>
              </div>
            </div>
          </div>`;

        // 그룹 크기 선택기
        const groupSizeSelect = document.getElementById('split-group-size');
        const customGroupRow = document.getElementById('split-custom-group-row');
        const ocrCheckbox = document.getElementById('split-ocr-filename');
        const ocrOptions = document.getElementById('split-ocr-options');

        groupSizeSelect.addEventListener('change', () => {
          customGroupRow.style.display = groupSizeSelect.value === 'custom' ? '' : 'none';
          // OCR 파일명은 그룹 크기 1에서만 사용 가능
          const isGroup = getGroupSize() > 1;
          ocrCheckbox.disabled = isGroup;
          if (isGroup) {
            ocrCheckbox.checked = false;
            ocrOptions.style.display = 'none';
          }
        });

        function getGroupSize() {
          if (groupSizeSelect.value === 'custom') {
            return parseInt(document.getElementById('split-custom-group').value) || 1;
          }
          return parseInt(groupSizeSelect.value) || 1;
        }

        // split-group-size의 실제 값을 hidden이 아닌 select에서 읽을 수 있도록
        // execute에서 사용할 때 custom 처리
        groupSizeSelect.getGroupSize = getGroupSize;

        // OCR 파일명 토글
        ocrCheckbox.addEventListener('change', () => {
          ocrOptions.style.display = ocrCheckbox.checked ? 'block' : 'none';
        });

        // 파일명 모드에 따라 옵션 토글
        const modeSelect = document.getElementById('split-filename-mode');
        modeSelect.addEventListener('change', () => {
          document.getElementById('split-line-number-row').style.display =
            modeSelect.value === 'line_number' ? 'flex' : 'none';
          document.getElementById('split-regex-row').style.display =
            modeSelect.value === 'regex' ? 'flex' : 'none';
        });
      }

      if (action === 'compress') {
        pageThumbnails.style.display = 'none';
        actionControls.innerHTML = `
          <div class="ocr-controls" style="padding:1rem;">
            <p style="text-align:center;color:var(--text-secondary);margin-bottom:1rem;">
              원본 파일 크기: <strong id="compress-original-size"></strong>
            </p>
            <div class="ocr-form-row" style="justify-content:center;">
              <div class="ocr-form-group">
                <label for="compress-mode">압축 방식:</label>
                <select id="compress-mode">
                  <option value="lossless">무손실 (품질 유지, 스트림 재압축)</option>
                  <option value="lossy">손실 허용 (이미지 다운샘플링)</option>
                </select>
              </div>
            </div>
            <div id="compress-lossy-options" class="ocr-form-row" style="justify-content:center;display:none;">
              <div class="ocr-form-group">
                <label for="compress-quality">손실 압축 품질:</label>
                <select id="compress-quality">
                  <option value="prepress">인쇄소 납품용 (300dpi, 최고 품질)</option>
                  <option value="printer">인쇄용 (300dpi, 고품질)</option>
                  <option value="ebook" selected>전자책/공유용 (150dpi)</option>
                  <option value="screen">화면용 (72dpi, 최소 크기)</option>
                </select>
              </div>
            </div>
            <p id="compress-mode-desc" style="text-align:center;color:var(--text-secondary);font-size:0.85rem;margin-top:0.5rem;">
              이미지 해상도와 품질을 유지하면서 스트림 재압축, 중복 객체 제거로 용량을 줄입니다.
            </p>
          </div>`;

        const file = state.uploadedFiles[0];
        document.getElementById('compress-original-size').textContent = formatSize(file.size);

        const modeSelect = document.getElementById('compress-mode');
        const lossyOpts = document.getElementById('compress-lossy-options');
        const modeDesc = document.getElementById('compress-mode-desc');
        modeSelect.addEventListener('change', () => {
          const isLossy = modeSelect.value === 'lossy';
          lossyOpts.style.display = isLossy ? 'flex' : 'none';
          modeDesc.textContent = isLossy
            ? '이미지를 지정 DPI로 다운샘플링합니다. 파일 크기가 크게 줄지만 이미지 품질이 저하될 수 있습니다.'
            : '이미지 해상도와 품질을 유지하면서 스트림 재압축, 중복 객체 제거로 용량을 줄입니다.';
        });
      }

      if (action === 'extract') {
        actionControls.innerHTML = `<p style="text-align:center;color:var(--text-secondary);">
          추출할 페이지를 체크하세요. (${state.pageCount}페이지 중 선택)</p>`;
      }
    } catch (err) {
      alert('PDF를 로드할 수 없습니다: ' + err.message);
      goBack();
    } finally {
      hideLoading();
    }
  }

  // === 병합 워크스페이스 ===
  async function setupMergeWorkspace() {
    if (state.uploadedFiles.length < 2) {
      alert('병합하려면 2개 이상의 PDF를 업로드해주세요.');
      goBack();
      return;
    }

    pageThumbnails.style.display = 'none';
    executeBtn.style.display = '';

    const ul = document.createElement('ul');
    ul.className = 'merge-file-list';
    ul.id = 'merge-list';

    state.uploadedFiles.forEach((f, idx) => {
      const li = document.createElement('li');
      li.dataset.fileId = f.fileId;
      li.setAttribute('draggable', 'true');

      const handle = document.createElement('span');
      handle.className = 'drag-handle';
      handle.textContent = '\u2630';

      const name = document.createElement('span');
      name.textContent = `${idx + 1}. ${f.originalName}`;

      li.appendChild(handle);
      li.appendChild(name);
      ul.appendChild(li);
    });

    actionControls.innerHTML = '<p style="text-align:center;color:var(--text-secondary);margin-bottom:1rem;">파일 순서를 드래그로 변경할 수 있습니다.</p>';
    actionControls.appendChild(ul);

    // 병합 파일 순서 드래그
    initMergeReorder(ul);
  }

  function initMergeReorder(ul) {
    let dragItem = null;

    ul.addEventListener('dragstart', (e) => {
      dragItem = e.target.closest('li');
      if (dragItem) dragItem.style.opacity = '0.4';
    });

    ul.addEventListener('dragover', (e) => {
      e.preventDefault();
      const li = e.target.closest('li');
      if (li && li !== dragItem) {
        const rect = li.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        if (e.clientY < mid) {
          ul.insertBefore(dragItem, li);
        } else {
          ul.insertBefore(dragItem, li.nextSibling);
        }
      }
    });

    ul.addEventListener('dragend', () => {
      if (dragItem) {
        dragItem.style.opacity = '';
        dragItem = null;
      }
    });
  }

  // === OCR 추출 워크스페이스 ===
  async function setupOcrExtractWorkspace() {
    const file = state.uploadedFiles[0];
    if (!file) {
      alert('파일을 먼저 업로드해주세요.');
      goBack();
      return;
    }

    state.activeFileId = file.fileId;
    pageThumbnails.style.display = 'none';
    executeBtn.style.display = 'none';
    ocrControls.style.display = 'block';

    const ocrStatus = document.getElementById('ocr-status');
    ocrStatus.style.display = 'none';
  }

  // OCR 추출 실행 버튼
  document.getElementById('ocr-extract-btn').addEventListener('click', async () => {
    const keyword = document.getElementById('ocr-keyword').value.trim();
    const matchMode = document.getElementById('ocr-match-mode').value;
    const logicMode = document.getElementById('ocr-logic-mode').value;
    const lang = document.getElementById('ocr-lang').value;
    const useRegex = document.getElementById('ocr-use-regex').checked;
    const caseSensitive = document.getElementById('ocr-case-sensitive').checked;

    if (!keyword) {
      alert('검색할 키워드를 입력해주세요.');
      return;
    }

    // 정규식 검증
    if (useRegex) {
      try {
        new RegExp(keyword);
      } catch (e) {
        alert('잘못된 정규식입니다: ' + e.message);
        return;
      }
    }

    showLoading();
    const ocrStatus = document.getElementById('ocr-status');
    const ocrResultsDetail = document.getElementById('ocr-results-detail');
    const ocrResultsList = document.getElementById('ocr-results-list');

    try {
      const result = await API.ocrExtract(
        state.activeFileId, keyword, matchMode, logicMode, useRegex, caseSensitive, lang
      );
      hideLoading();

      // 상태 표시
      ocrStatus.style.display = 'block';
      ocrStatus.className = 'ocr-status';

      if (result.matchedPages.length === 0) {
        ocrStatus.textContent = '조건에 맞는 페이지가 없습니다.';
        ocrStatus.classList.add('error');
      } else {
        ocrStatus.textContent = `매칭된 페이지: ${result.matchedPages.join(', ')} (총 ${result.matchedPages.length}페이지)`;
      }

      // OCR 상세 결과 표시
      if (result.ocrResults && result.ocrResults.length > 0) {
        ocrResultsDetail.style.display = 'block';
        ocrResultsList.innerHTML = '';

        result.ocrResults.forEach(r => {
          const isMatched = result.matchedPages.includes(r.page);
          const item = document.createElement('div');
          item.className = `ocr-result-item ${isMatched ? 'matched' : 'unmatched'}`;
          item.innerHTML = `
            <div class="ocr-result-header">
              <span class="ocr-result-page">${r.page}페이지 ${isMatched ? '(매칭)' : ''}</span>
              <span class="ocr-result-confidence">인식률: ${Math.round(r.confidence)}%</span>
            </div>
            <div class="ocr-result-preview">${escapeHtml(r.preview || '(텍스트 없음)')}</div>
          `;
          ocrResultsList.appendChild(item);
        });
      }

      // 매칭된 페이지가 있으면 결과 다운로드 표시
      if (result.outputId) {
        showResult(result.outputId, result.filename,
          `"${keyword}" 조건으로 ${result.matchedPages.length}페이지가 추출되었습니다.`);
      }
    } catch (err) {
      hideLoading();
      ocrStatus.style.display = 'block';
      ocrStatus.className = 'ocr-status error';
      ocrStatus.textContent = '오류: ' + err.message;
    }
  });

  // === Excel 조건부 추출 워크스페이스 (개선된 4단계) ===
  async function setupExcelExtractWorkspace() {
    const file = state.uploadedFiles[0];
    if (!file) {
      alert('PDF 파일을 먼저 업로드해주세요.');
      goBack();
      return;
    }

    state.activeFileId = file.fileId;
    state.excelFile = null;
    state.excelData = null;      // 파싱된 Excel 데이터
    state.columnRoles = {};      // { keyword: 'col', filename: 'col', count: 'col' }
    state.selectedRegion = null; // OCR 영역
    pageThumbnails.style.display = 'none';
    executeBtn.style.display = 'none';
    document.getElementById('excel-controls').style.display = 'block';
    document.getElementById('excel-status').style.display = 'none';
    document.getElementById('excel-results-detail').style.display = 'none';

    // 모든 단계 초기화
    showExcelStep('A');

    // 드롭존 초기화
    const excelDropZone = document.getElementById('excel-drop-zone');
    excelDropZone.style.display = '';
    excelDropZone.classList.remove('has-file');
    excelDropZone.querySelector('.drop-zone-content').innerHTML = `
      <p>Excel 파일을 여기에 드래그하거나</p>
      <button type="button" id="excel-select-btn" class="btn btn-secondary">Excel 파일 선택</button>
      <input type="file" id="excel-file-input" accept=".xlsx,.xls" hidden>
      <p class="hint">.xlsx, .xls 파일</p>
    `;
    document.getElementById('excel-table-container').style.display = 'none';
    document.getElementById('ocr-test-result').style.display = 'none';
    document.getElementById('region-info').style.display = 'none';

    // 이벤트 재바인딩
    setupExcelDropEvents();

    // PDF 미리보기 리셋
    PdfPreview.resetLargePreview();
  }

  function showExcelStep(step) {
    ['A', 'B', 'C', 'D'].forEach(s => {
      const el = document.getElementById(`excel-step-${s.toLowerCase()}`);
      if (el) el.style.display = s === step ? 'block' : 'none';
    });

    // 단계 표시 업데이트
    document.querySelectorAll('.step-indicator').forEach(ind => {
      const indStep = ind.dataset.step;
      ind.classList.remove('active', 'completed');
      if (indStep === step) {
        ind.classList.add('active');
      } else if (indStep < step) {
        ind.classList.add('completed');
      }
    });
  }

  // Excel 드롭존 이벤트 설정
  function setupExcelDropEvents() {
    const excelDropZone = document.getElementById('excel-drop-zone');
    const selectBtn = excelDropZone.querySelector('#excel-select-btn');
    const fileInput = excelDropZone.querySelector('#excel-file-input');

    if (selectBtn) {
      selectBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput.click();
      });
    }

    excelDropZone.addEventListener('click', (e) => {
      if (e.target.tagName !== 'BUTTON') {
        fileInput.click();
      }
    });

    excelDropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      excelDropZone.classList.add('drag-over');
    });

    excelDropZone.addEventListener('dragleave', () => {
      excelDropZone.classList.remove('drag-over');
    });

    excelDropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      excelDropZone.classList.remove('drag-over');
      const file = [...e.dataTransfer.files].find(f =>
        f.name.match(/\.(xlsx|xls)$/i)
      );
      if (file) {
        handleExcelFile(file);
      } else {
        alert('Excel 파일(.xlsx, .xls)만 드롭할 수 있습니다.');
      }
    });

    fileInput.addEventListener('change', (e) => {
      if (e.target.files[0]) {
        handleExcelFile(e.target.files[0]);
      }
    });
  }

  function handleExcelFile(file) {
    state.excelFile = file;

    // 드롭존을 선택 완료 상태로 변경
    const excelDropZone = document.getElementById('excel-drop-zone');
    excelDropZone.classList.add('has-file');
    excelDropZone.querySelector('.drop-zone-content').innerHTML = `
      <p style="margin:0;"><strong>${escapeHtml(file.name)}</strong> (${formatSize(file.size)})</p>
      <p class="hint" style="margin:0;">다른 파일을 드래그하거나 클릭하여 변경</p>
    `;

    // 클라이언트 사이드 Excel 파싱 (SheetJS)
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[sheetName];
        const rows = XLSX.utils.sheet_to_json(sheet);

        if (rows.length === 0) {
          alert('Excel 파일에 데이터가 없습니다.');
          return;
        }

        const headers = Object.keys(rows[0]);
        state.excelData = { headers, rows };
        state.columnRoles = {};

        renderInteractiveExcelTable();
        document.getElementById('excel-table-container').style.display = 'block';
      } catch (err) {
        alert('Excel 파싱 오류: ' + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function renderInteractiveExcelTable() {
    const { headers, rows } = state.excelData;
    const container = document.getElementById('excel-interactive-table');
    const previewRows = rows.slice(0, 20);

    let tableHtml = '<table><thead><tr>';
    headers.forEach(h => {
      const role = getColumnRole(h);
      const roleClass = role ? `column-role-${role}` : '';
      const roleBadge = role ? `<span class="column-role-badge ${roleClass}">${getRoleName(role)}</span>` : '';
      tableHtml += `<th class="interactive-header ${roleClass}" data-column="${escapeHtml(h)}">${escapeHtml(h)}${roleBadge}</th>`;
    });
    tableHtml += '</tr></thead><tbody>';

    previewRows.forEach(row => {
      tableHtml += '<tr>';
      headers.forEach(h => {
        const val = row[h] !== undefined ? String(row[h]) : '';
        tableHtml += `<td>${escapeHtml(val)}</td>`;
      });
      tableHtml += '</tr>';
    });

    if (rows.length > 20) {
      tableHtml += `<tr><td colspan="${headers.length}" style="text-align:center;color:var(--text-secondary);font-style:italic;">... 외 ${rows.length - 20}행 더 있음 (총 ${rows.length}행)</td></tr>`;
    }
    tableHtml += '</tbody></table>';
    container.innerHTML = tableHtml;

    // 헤더 클릭 이벤트
    container.querySelectorAll('.interactive-header').forEach(th => {
      th.addEventListener('click', () => {
        showColumnRoleMenu(th, th.dataset.column);
      });
    });

    updateRoleSummary();
  }

  function getColumnRole(columnName) {
    for (const [role, col] of Object.entries(state.columnRoles)) {
      if (col === columnName) return role;
    }
    return null;
  }

  function getRoleName(role) {
    const names = { keyword: '키워드', filename: '파일명', count: '페이지수' };
    return names[role] || role;
  }

  function showColumnRoleMenu(thElement, columnName) {
    // 기존 메뉴 제거
    document.querySelectorAll('.column-role-menu').forEach(m => m.remove());

    const menu = document.createElement('div');
    menu.className = 'column-role-menu';

    const currentRole = getColumnRole(columnName);
    const roles = [
      { id: 'keyword', label: '키워드 컬럼', color: '#3b82f6' },
      { id: 'filename', label: '파일명 컬럼', color: '#22c55e' },
      { id: 'count', label: '페이지수 컬럼', color: '#f59e0b' },
      { id: '', label: '역할 없음', color: '#94a3b8' }
    ];

    roles.forEach(r => {
      const item = document.createElement('div');
      item.className = 'column-role-menu-item';
      if ((r.id === '' && !currentRole) || r.id === currentRole) {
        item.classList.add('selected');
      }
      item.innerHTML = `<span class="role-dot" style="background:${r.color};"></span> ${r.label}`;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        setColumnRole(columnName, r.id);
        menu.remove();
      });
      menu.appendChild(item);
    });

    // 메뉴 위치
    const rect = thElement.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.top = (rect.bottom + 4) + 'px';
    menu.style.left = rect.left + 'px';
    menu.style.zIndex = '1000';

    document.body.appendChild(menu);

    // 바깥 클릭 시 닫기
    const closeMenu = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('click', closeMenu);
      }
    };
    setTimeout(() => document.addEventListener('click', closeMenu), 0);
  }

  function setColumnRole(columnName, role) {
    // 기존에 같은 역할이 있으면 제거
    if (role) {
      for (const [r, col] of Object.entries(state.columnRoles)) {
        if (r === role) delete state.columnRoles[r];
      }
      state.columnRoles[role] = columnName;
    } else {
      // 역할 없음 - 이 컬럼의 역할 제거
      for (const [r, col] of Object.entries(state.columnRoles)) {
        if (col === columnName) delete state.columnRoles[r];
      }
    }

    renderInteractiveExcelTable();
  }

  function updateRoleSummary() {
    const summaryDiv = document.getElementById('excel-role-summary');
    const { keyword, filename, count } = state.columnRoles;

    if (!keyword && !filename && !count) {
      summaryDiv.style.display = 'none';
      return;
    }

    summaryDiv.style.display = 'block';
    let html = '';
    if (keyword) html += `<span class="column-role-badge column-role-keyword">키워드: ${escapeHtml(keyword)}</span> `;
    if (filename) html += `<span class="column-role-badge column-role-filename">파일명: ${escapeHtml(filename)}</span> `;
    if (count) html += `<span class="column-role-badge column-role-count">페이지수: ${escapeHtml(count)}</span>`;
    summaryDiv.innerHTML = html;
  }

  // Step A → B 전환
  document.getElementById('excel-step-a-next').addEventListener('click', async () => {
    if (!state.excelData) {
      alert('Excel 파일을 먼저 업로드해주세요.');
      return;
    }
    if (!state.columnRoles.keyword) {
      alert('키워드 컬럼을 지정해주세요. 테이블 헤더를 클릭하세요.');
      return;
    }

    showExcelStep('B');

    // PDF 대형 미리보기 렌더링
    const file = state.uploadedFiles[0];
    const url = API.getFileUrl(file.fileId);
    const container = document.getElementById('pdf-large-preview');
    showLoading('PDF 페이지 로딩 중...');
    try {
      await PdfPreview.renderLargePreview(url, container, 1);
    } catch (err) {
      alert('PDF 로드 실패: ' + err.message);
    }
    hideLoading();
  });

  // Step B 영역 관련 이벤트
  // 영역 선택 상태를 주기적으로 체크
  const regionCheckInterval = setInterval(() => {
    const region = PdfPreview.getSelectedRegion();
    const regionInfo = document.getElementById('region-info');
    if (!regionInfo) return;

    if (region) {
      regionInfo.style.display = 'flex';
      state.selectedRegion = region;
      document.getElementById('region-coords').textContent =
        `영역: X=${(region.x * 100).toFixed(1)}%, Y=${(region.y * 100).toFixed(1)}%, W=${(region.width * 100).toFixed(1)}%, H=${(region.height * 100).toFixed(1)}%`;
    } else {
      regionInfo.style.display = 'none';
      state.selectedRegion = null;
    }
  }, 300);

  // OCR 테스트 버튼
  document.getElementById('ocr-test-btn').addEventListener('click', async () => {
    const region = PdfPreview.getSelectedRegion();
    if (!region) {
      alert('먼저 영역을 선택해주세요.');
      return;
    }

    showLoading('선택 영역 OCR 중...');
    try {
      const pageNum = PdfPreview.getCurrentPage();
      const lang = document.getElementById('excel-lang').value;
      const result = await API.ocrRegion(state.activeFileId, pageNum, region, lang);

      hideLoading();
      const resultDiv = document.getElementById('ocr-test-result');
      resultDiv.style.display = 'block';
      document.getElementById('ocr-test-text').textContent = result.text || '(텍스트 없음)';
      document.getElementById('ocr-test-confidence').textContent = `인식률: ${Math.round(result.confidence)}%`;
    } catch (err) {
      hideLoading();
      alert('OCR 테스트 오류: ' + err.message);
    }
  });

  // 영역 초기화 버튼
  document.getElementById('region-clear-btn').addEventListener('click', () => {
    PdfPreview.resetLargePreview();
    state.selectedRegion = null;
    document.getElementById('region-info').style.display = 'none';
    document.getElementById('ocr-test-result').style.display = 'none';

    // 다시 렌더링
    const file = state.uploadedFiles[0];
    const url = API.getFileUrl(file.fileId);
    const container = document.getElementById('pdf-large-preview');
    PdfPreview.renderLargePreview(url, container, 1);
  });

  // Step B → A 전환
  document.getElementById('excel-step-b-prev').addEventListener('click', () => {
    showExcelStep('A');
  });

  // Step B → C 전환
  document.getElementById('excel-step-b-next').addEventListener('click', () => {
    showExcelStep('C');
  });

  // Step C: 샘플 미리보기
  document.getElementById('excel-preview-btn').addEventListener('click', async () => {
    if (!state.excelData) {
      alert('Excel 데이터가 없습니다.');
      return;
    }

    const file = state.uploadedFiles[0];
    if (!file) return;

    const samplePages = parseInt(document.getElementById('excel-sample-pages').value) || 3;
    const lang = document.getElementById('excel-lang').value;
    const defaultCount = parseInt(document.getElementById('excel-default-count').value) || 1;
    const region = state.selectedRegion;

    showLoading('샘플 페이지 OCR 및 매칭 중...');

    try {
      const excelDataPayload = {
        headers: state.excelData.headers,
        rows: state.excelData.rows,
        keywordColumn: state.columnRoles.keyword || state.excelData.headers[0],
        filenameColumn: state.columnRoles.filename || null,
        countColumn: state.columnRoles.count || null
      };

      let preview;
      if (region) {
        // 영역 OCR 사용
        preview = await API.excelRegionPreview(
          state.activeFileId,
          excelDataPayload,
          region,
          { defaultCount, lang, samplePages }
        );
      } else {
        // 전체 페이지 OCR (기존 방식 - 서버에 Excel 파일 전송)
        const pdfUrl = API.getFileUrl(file.fileId);
        const pdfBlob = await fetch(pdfUrl).then(r => r.blob());
        const pdfFile = new File([pdfBlob], file.originalName || 'input.pdf', { type: 'application/pdf' });

        preview = await API.excelPreview(pdfFile, state.excelFile, {
          keywordColumn: excelDataPayload.keywordColumn,
          countColumn: excelDataPayload.countColumn || undefined,
          filenameColumn: excelDataPayload.filenameColumn || undefined,
          defaultCount,
          lang,
          samplePages
        });
      }

      hideLoading();
      renderExcelPreviewResult(preview);
    } catch (err) {
      hideLoading();
      alert('미리보기 오류: ' + err.message);
    }
  });

  function renderExcelPreviewResult(preview) {
    const resultDiv = document.getElementById('excel-preview-result');
    resultDiv.style.display = 'block';

    // 요약 정보
    const summaryDiv = document.getElementById('excel-preview-summary');
    const matchedCount = preview.sampleMatches.filter(m => m.matchedInSample.length > 0).length;
    summaryDiv.innerHTML = `
      <strong>미리보기 요약</strong><br>
      PDF 전체: ${preview.totalPdfPages}페이지 / 샘플 OCR: ${preview.samplePagesOcred}페이지<br>
      Excel 행: ${preview.totalExcelRows}행 / 유효 조건: ${preview.totalConditions}개<br>
      키워드 컬럼: <strong>${escapeHtml(preview.keywordColumn)}</strong>
      ${preview.countColumn ? ' / 페이지수 컬럼: <strong>' + escapeHtml(preview.countColumn) + '</strong>' : ''}
      ${preview.filenameColumn ? ' / 파일명 컬럼: <strong>' + escapeHtml(preview.filenameColumn) + '</strong>' : ''}<br>
      샘플에서 매칭된 조건: <strong>${matchedCount} / ${preview.totalConditions}개</strong>
      ${state.selectedRegion ? '<br>OCR 모드: <strong>선택 영역</strong>' : '<br>OCR 모드: <strong>전체 페이지</strong>'}
    `;

    // 나란히 비교 테이블
    const comparisonDiv = document.getElementById('excel-comparison-table');
    if (preview.sampleOcrResults && preview.sampleMatches) {
      let compHtml = '<table><thead><tr><th>페이지</th><th>OCR 텍스트 (일부)</th><th>매칭된 Excel 키워드</th><th>매칭 여부</th></tr></thead><tbody>';

      preview.sampleOcrResults.forEach(ocr => {
        const matchedKeywords = preview.sampleMatches
          .filter(m => m.matchedInSample.some(ms => ms.page === ocr.page))
          .map(m => m.keyword);

        const hasMatch = matchedKeywords.length > 0;
        compHtml += `<tr class="${hasMatch ? 'comparison-matched' : 'comparison-unmatched'}">
          <td><strong>${ocr.page}</strong></td>
          <td class="ocr-text-cell">${escapeHtml((ocr.preview || '').substring(0, 100))}</td>
          <td>${matchedKeywords.length > 0 ? matchedKeywords.map(k => escapeHtml(k)).join(', ') : '-'}</td>
          <td>${hasMatch ? '<span class="match-yes">O</span>' : '<span class="match-no">X</span>'}</td>
        </tr>`;
      });
      compHtml += '</tbody></table>';
      comparisonDiv.innerHTML = compHtml;
    }

    // Excel 데이터 미리보기 테이블
    const dataPreviewDiv = document.getElementById('excel-data-preview');
    if (preview.rowsPreview && preview.rowsPreview.length > 0) {
      let tableHtml = '<table><thead><tr>';
      preview.headers.forEach(h => {
        const isKwCol = h === preview.keywordColumn;
        tableHtml += `<th${isKwCol ? ' style="background:#dbeafe;color:#1d4ed8;"' : ''}>${escapeHtml(h)}</th>`;
      });
      tableHtml += '</tr></thead><tbody>';
      preview.rowsPreview.forEach(row => {
        tableHtml += '<tr>';
        preview.headers.forEach(h => {
          const isKwCol = h === preview.keywordColumn;
          tableHtml += `<td${isKwCol ? ' style="font-weight:600;"' : ''}>${escapeHtml(row[h] || '')}</td>`;
        });
        tableHtml += '</tr>';
      });
      if (preview.totalExcelRows > 20) {
        tableHtml += `<tr><td colspan="${preview.headers.length}" style="text-align:center;color:var(--text-secondary);font-style:italic;">... 외 ${preview.totalExcelRows - 20}행 더 있음</td></tr>`;
      }
      tableHtml += '</tbody></table>';
      dataPreviewDiv.innerHTML = tableHtml;
    }

    // 샘플 OCR 결과
    const ocrPreviewDiv = document.getElementById('excel-ocr-preview');
    ocrPreviewDiv.innerHTML = '';
    preview.sampleOcrResults.forEach(r => {
      const item = document.createElement('div');
      item.className = 'ocr-result-item matched';
      item.innerHTML = `
        <div class="ocr-result-header">
          <span class="ocr-result-page">${r.page}페이지</span>
          <span class="ocr-result-confidence">인식률: ${Math.round(r.confidence)}%</span>
        </div>
        <div class="ocr-result-preview">${escapeHtml(r.preview || '(텍스트 없음)')}</div>
      `;
      ocrPreviewDiv.appendChild(item);
    });

    // 샘플 매칭 결과
    const matchPreviewDiv = document.getElementById('excel-match-preview');
    matchPreviewDiv.innerHTML = '';
    preview.sampleMatches.forEach(m => {
      const hasMatch = m.matchedInSample.length > 0;
      const item = document.createElement('div');
      item.className = `excel-result-item ${hasMatch ? 'matched' : 'unmatched'}`;

      let innerHtml = `
        <div class="excel-result-keyword">
          행 ${m.rowIndex}: "${escapeHtml(m.keyword)}" (${m.count}페이지씩)
          ${m.filename !== m.keyword ? '→ 파일명: ' + escapeHtml(m.filename) : ''}
        </div>
      `;

      if (hasMatch) {
        m.matchedInSample.forEach(match => {
          innerHtml += `
            <div class="excel-result-pages">${match.page}페이지에서 매칭 (인식률: ${Math.round(match.confidence)}%)</div>
            ${match.snippet ? `<div class="match-snippet">${highlightKeyword(escapeHtml(match.snippet), m.keyword)}</div>` : ''}
          `;
        });
      } else {
        innerHtml += `<div class="excel-result-pages">샘플 ${preview.samplePagesOcred}페이지 내에서 매칭 없음 (전체 실행 시 매칭될 수 있음)</div>`;
      }

      item.innerHTML = innerHtml;
      matchPreviewDiv.appendChild(item);
    });

    // Step D로 이동 시 사용할 데이터 저장
    state.lastPreview = preview;
  }

  function highlightKeyword(text, keyword) {
    const regex = new RegExp(`(${keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    return text.replace(regex, '<mark>$1</mark>');
  }

  // Step C → B 전환
  document.getElementById('excel-step-c-prev').addEventListener('click', () => {
    showExcelStep('B');
  });

  // Step C → D 전환
  document.getElementById('excel-step-c-next').addEventListener('click', () => {
    if (!state.lastPreview) {
      alert('먼저 샘플 미리보기를 실행해주세요.');
      return;
    }
    showExcelStep('D');

    const preview = state.lastPreview;
    const finalSummary = document.getElementById('excel-final-summary');
    finalSummary.innerHTML = `
      <strong>추출 설정 요약</strong><br>
      PDF: ${preview.totalPdfPages}페이지<br>
      Excel 조건: ${preview.totalConditions}개<br>
      키워드 컬럼: <strong>${escapeHtml(preview.keywordColumn)}</strong><br>
      OCR 모드: <strong>${state.selectedRegion ? '선택 영역' : '전체 페이지'}</strong><br>
      출력 방식: <strong>${document.getElementById('excel-output-mode').value === 'zip' ? '행별 개별 PDF (zip)' : '하나의 PDF'}</strong>
    `;

    document.getElementById('preview-confirm-msg').textContent =
      `전체 ${preview.totalPdfPages}페이지를 OCR하고 ${preview.totalConditions}개 조건으로 추출하시겠습니까?`;
  });

  // 확인 후 전체 추출 실행
  document.getElementById('excel-confirm-btn').addEventListener('click', async () => {
    executeExcelExtract();
  });

  // 취소 (이전 단계로)
  document.getElementById('excel-cancel-btn').addEventListener('click', () => {
    showExcelStep('C');
  });

  // Excel 조건 추출 실행 (진행률 표시 지원)
  async function executeExcelExtract() {
    if (!state.excelData) {
      alert('Excel 데이터가 없습니다.');
      return;
    }

    const file = state.uploadedFiles[0];
    if (!file) {
      alert('PDF 파일이 없습니다.');
      return;
    }

    showLoading('OCR 준비 중...', true);
    updateProgress(0, 0, 1); // 초기 상태

    // 진행률 콜백
    const onProgress = (data) => {
      if (data.phase === 'ocr') {
        const percent = Math.round((data.current / data.total) * 100);
        progressFill.style.width = percent + '%';
        progressText.textContent = `${data.current} / ${data.total} 페이지 OCR 완료 (${percent}%)`;
        loadingText.textContent = `OCR 진행 중... (${data.current}/${data.total} 페이지)`;
      } else if (data.phase === 'matching') {
        progressFill.style.width = '100%';
        progressText.textContent = 'Excel 키워드 매칭 중...';
        loadingText.textContent = 'Excel 키워드 매칭 및 PDF 추출 중...';
      }
    };

    try {
      const defaultCount = parseInt(document.getElementById('excel-default-count').value) || 1;
      const lang = document.getElementById('excel-lang').value;
      const outputMode = document.getElementById('excel-output-mode').value;
      const region = state.selectedRegion;

      const excelDataPayload = {
        headers: state.excelData.headers,
        rows: state.excelData.rows,
        keywordColumn: state.columnRoles.keyword || state.excelData.headers[0],
        filenameColumn: state.columnRoles.filename || null,
        countColumn: state.columnRoles.count || null
      };

      let result;
      if (region) {
        // 영역 OCR 사용 (진행률 지원)
        result = await API.excelRegionExtractWithProgress(
          state.activeFileId,
          excelDataPayload,
          region,
          { defaultCount, lang, outputMode },
          onProgress
        );
      } else {
        // 전체 페이지 OCR (진행률 지원)
        const pdfUrl = API.getFileUrl(file.fileId);
        const pdfBlob = await fetch(pdfUrl).then(r => r.blob());
        const pdfFile = new File([pdfBlob], file.originalName || 'input.pdf', { type: 'application/pdf' });

        result = await API.excelExtractWithProgress(pdfFile, state.excelFile, {
          keywordColumn: excelDataPayload.keywordColumn,
          countColumn: excelDataPayload.countColumn || undefined,
          filenameColumn: excelDataPayload.filenameColumn || undefined,
          defaultCount,
          lang,
          outputMode
        }, onProgress);
      }

      hideLoading();

      const excelStatus = document.getElementById('excel-status');
      excelStatus.style.display = 'block';

      if (!result.outputId) {
        excelStatus.className = 'ocr-status error';
        excelStatus.textContent = '조건에 맞는 페이지가 없습니다.';
      } else {
        excelStatus.className = 'ocr-status';
        excelStatus.textContent = `총 ${result.totalExtracted}페이지가 추출되었습니다. (페이지: ${result.extractedPages.join(', ')})`;
      }

      // 행별 결과 표시
      if (result.results && result.results.length > 0) {
        const detailDiv = document.getElementById('excel-results-detail');
        detailDiv.style.display = 'block';
        const listDiv = document.getElementById('excel-results-list');
        listDiv.innerHTML = '';

        result.results.forEach(r => {
          const hasMatch = r.matchedStartPages.length > 0;
          const item = document.createElement('div');
          item.className = `excel-result-item ${hasMatch ? 'matched' : 'unmatched'}`;
          item.innerHTML = `
            <div class="excel-result-keyword">행 ${r.rowIndex}: "${escapeHtml(r.keyword)}" (${r.count}페이지씩)</div>
            <div class="excel-result-pages">
              ${hasMatch
                ? `매칭 시작 페이지: ${r.matchedStartPages.join(', ')} → 추출: ${r.extractedPages.join(', ')}`
                : '매칭 없음'}
            </div>
          `;
          listDiv.appendChild(item);
        });
      }

      if (result.outputId) {
        showResult(result.outputId, result.filename,
          `Excel 조건으로 총 ${result.totalExtracted}페이지가 추출되었습니다.`);
      }
    } catch (err) {
      hideLoading();
      const excelStatus = document.getElementById('excel-status');
      excelStatus.style.display = 'block';
      excelStatus.className = 'ocr-status error';
      excelStatus.textContent = '오류: ' + err.message;
    }
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // === 실행 ===
  executeBtn.addEventListener('click', async () => {
    showLoading();
    try {
      let result;

      switch (state.currentAction) {
        case 'split': {
          const splitOptions = {};
          const ocrCb = document.getElementById('split-ocr-filename');
          if (ocrCb && ocrCb.checked) {
            splitOptions.useOcrFilename = true;
            splitOptions.lang = document.getElementById('split-ocr-lang').value;
            splitOptions.filenameMode = document.getElementById('split-filename-mode').value;
            if (splitOptions.filenameMode === 'line_number') {
              splitOptions.filenameLineNumber = parseInt(document.getElementById('split-line-number').value) || 1;
            }
            if (splitOptions.filenameMode === 'regex') {
              splitOptions.filenamePattern = document.getElementById('split-regex-pattern').value;
            }
          }
          const groupSizeEl = document.getElementById('split-group-size');
          if (groupSizeEl) {
            if (groupSizeEl.value === 'custom') {
              splitOptions.groupSize = parseInt(document.getElementById('split-custom-group')?.value) || 1;
            } else {
              splitOptions.groupSize = parseInt(groupSizeEl.value) || 1;
            }
          }
          result = await API.split(state.activeFileId, splitOptions);

          let splitMsg = '각 페이지가 개별 PDF로 분할되었습니다.';
          if (result.pages) {
            splitMsg += '\n파일명: ' + result.pages.map(p => p.filename).join(', ');
          }
          showResult(result.outputId, result.filename, splitMsg);
          break;
        }

        case 'merge': {
          const mergeList = document.getElementById('merge-list');
          const fileIds = Array.from(mergeList.querySelectorAll('li'))
            .map(li => li.dataset.fileId);
          result = await API.merge(fileIds);
          showResult(result.outputId, result.filename, `${fileIds.length}개 파일이 하나로 병합되었습니다.`);
          break;
        }

        case 'extract': {
          const pages = PdfPreview.getSelectedPages();
          if (pages.length === 0) {
            alert('추출할 페이지를 선택해주세요.');
            hideLoading();
            return;
          }
          result = await API.extract(state.activeFileId, pages);
          showResult(result.outputId, result.filename, `${pages.length}페이지가 추출되었습니다.`);
          break;
        }

        case 'rotate': {
          const rotBtns = pageThumbnails.querySelectorAll('.thumb-rotate-btn');
          const rotations = [];
          rotBtns.forEach(btn => {
            const angle = parseInt(btn.dataset.rotation) || 0;
            if (angle > 0) {
              rotations.push({ page: parseInt(btn.dataset.pageNum), angle });
            }
          });
          if (rotations.length === 0) {
            alert('회전할 페이지를 선택해주세요. (회전 버튼을 클릭)');
            hideLoading();
            return;
          }
          result = await API.rotate(state.activeFileId, rotations);
          showResult(result.outputId, result.filename, `${rotations.length}페이지가 회전되었습니다.`);
          break;
        }

        case 'reorder': {
          const order = DragDrop.getPageOrder(pageThumbnails);
          result = await API.reorder(state.activeFileId, order);
          showResult(result.outputId, result.filename, '페이지 순서가 변경되었습니다.');
          break;
        }

        case 'compress': {
          const mode = document.getElementById('compress-mode').value;
          const quality = document.getElementById('compress-quality').value;
          result = await API.compress(state.activeFileId, mode, quality);
          const origStr = formatSize(result.originalSize);
          const compStr = formatSize(result.compressedSize);
          const ratio = ((1 - result.compressedSize / result.originalSize) * 100).toFixed(1);
          const modeLabel = mode === 'lossless' ? '무손실' : '손실';
          showResult(result.outputId, result.filename,
            `${modeLabel} 압축 완료: ${origStr} → ${compStr} (${ratio}% 감소)`);
          break;
        }
      }
    } catch (err) {
      alert('작업 중 오류: ' + err.message);
    } finally {
      hideLoading();
    }
  });

  function showResult(outputId, filename, message) {
    workspaceSection.style.display = 'none';
    resultSection.style.display = 'block';
    resultMessage.textContent = message;
    downloadLink.href = API.getDownloadUrl(outputId);
    downloadLink.setAttribute('download', filename);
    downloadLink.textContent = `${filename} 다운로드`;
  }

  // === 네비게이션 ===
  backBtn.addEventListener('click', goBack);

  function goBack() {
    workspaceSection.style.display = 'none';
    ocrControls.style.display = 'none';
    document.getElementById('excel-controls').style.display = 'none';
    document.getElementById('excel-preview-result').style.display = 'none';
    uploadSection.style.display = 'block';
    actionSection.style.display = state.uploadedFiles.length > 0 ? 'block' : 'none';
    pageThumbnails.innerHTML = '';
    actionControls.innerHTML = '';
    state.currentAction = null;
    state.activeFileId = null;
    state.excelFile = null;
    state.excelData = null;
    state.columnRoles = {};
    state.selectedRegion = null;
    state.lastPreview = null;
    PdfPreview.resetLargePreview();
    PdfPreview.resetThumbnails();
  }

  resetBtn.addEventListener('click', () => {
    state.uploadedFiles = [];
    state.currentAction = null;
    state.activeFileId = null;
    state.pageCount = 0;
    state.excelFile = null;
    state.excelData = null;
    state.columnRoles = {};
    state.selectedRegion = null;
    state.lastPreview = null;

    uploadSection.style.display = 'block';
    actionSection.style.display = 'none';
    workspaceSection.style.display = 'none';
    resultSection.style.display = 'none';
    ocrControls.style.display = 'none';
    document.getElementById('excel-controls').style.display = 'none';
    document.getElementById('excel-preview-result').style.display = 'none';
    uploadedFilesDiv.style.display = 'none';
    pageThumbnails.innerHTML = '';
    actionControls.innerHTML = '';
    fileListUl.innerHTML = '';
    PdfPreview.resetLargePreview();
    PdfPreview.resetThumbnails();
  });

  // === 유틸 ===
  const loadingText = document.getElementById('loading-text');
  const progressContainer = document.getElementById('progress-container');
  const progressFill = document.getElementById('progress-fill');
  const progressText = document.getElementById('progress-text');

  function showLoading(text, showProgress) {
    loadingOverlay.style.display = 'flex';
    loadingText.textContent = text || '처리 중...';
    if (showProgress) {
      progressContainer.style.display = 'block';
      progressFill.style.width = '0%';
      progressText.textContent = '0%';
    } else {
      progressContainer.style.display = 'none';
    }
  }

  function hideLoading() {
    loadingOverlay.style.display = 'none';
    progressContainer.style.display = 'none';
  }

  function updateProgress(percent, loaded, total) {
    progressFill.style.width = percent + '%';
    const loadedMB = (loaded / (1024 * 1024)).toFixed(1);
    const totalMB = (total / (1024 * 1024)).toFixed(1);
    progressText.textContent = `${percent}% (${loadedMB}MB / ${totalMB}MB)`;
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
});
