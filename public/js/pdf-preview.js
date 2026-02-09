/**
 * PDF 미리보기 - pdfjs-dist로 각 페이지를 canvas 썸네일로 렌더링
 */
const PdfPreview = (() => {
  let pdfjsLib = null;
  let initialized = false;

  // 페이지네이션 상태
  const PAGE_SIZE = 20;
  let _thumbPdf = null;
  let _thumbTotalPages = 0;
  let _thumbContainer = null;
  let _thumbOptions = {};
  let _thumbCurrentStart = 1;
  let _thumbUrl = null;
  let _thumbNavEl = null;

  // 전체 선택 상태 관리 (extract 모드용)
  const _selectionState = new Map(); // pageNum → boolean

  async function init() {
    if (initialized) return;

    // pdf.js를 동적으로 로드
    if (typeof window.pdfjsLib !== 'undefined') {
      pdfjsLib = window.pdfjsLib;
    } else {
      // CDN에서 로드
      pdfjsLib = await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.9.155/pdf.min.mjs');
    }

    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.9.155/pdf.worker.min.mjs';
    initialized = true;
  }

  /**
   * PDF 파일의 페이지를 썸네일로 렌더링 (페이지네이션 지원)
   * @param {string} url - PDF 파일 URL
   * @param {HTMLElement} container - 썸네일을 넣을 컨테이너
   * @param {object} options - { selectable, rotatable, draggable }
   * @returns {Promise<number>} 페이지 수
   */
  async function renderThumbnails(url, container, options = {}) {
    await init();

    const loadingTask = pdfjsLib.getDocument(url);
    _thumbPdf = await loadingTask.promise;
    _thumbTotalPages = _thumbPdf.numPages;
    _thumbOptions = options;
    _thumbContainer = container;
    _thumbUrl = url;
    _thumbCurrentStart = 1;

    // 선택 상태 초기화 (extract 모드: 기본 전체 선택)
    _selectionState.clear();
    if (options.selectable) {
      for (let i = 1; i <= _thumbTotalPages; i++) {
        _selectionState.set(i, true);
      }
    }

    container.innerHTML = '';

    // 기존 네비게이션 바 제거
    if (_thumbNavEl && _thumbNavEl.parentElement) {
      _thumbNavEl.parentElement.removeChild(_thumbNavEl);
    }
    _thumbNavEl = null;

    // 페이지가 PAGE_SIZE 초과 시 네비게이션 바 생성
    if (_thumbTotalPages > PAGE_SIZE) {
      _thumbNavEl = createThumbNav();
      container.parentElement.insertBefore(_thumbNavEl, container);
    }

    // 첫 페이지 범위 렌더링
    await renderPageRange(1);

    return _thumbTotalPages;
  }

  /**
   * 네비게이션 바 생성
   */
  function createThumbNav() {
    const nav = document.createElement('div');
    nav.className = 'thumb-nav';
    nav.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:0.75rem;padding:0.75rem;margin-bottom:0.5rem;background:var(--bg-secondary,#f1f5f9);border-radius:8px;';

    nav.innerHTML = `
      <button class="btn btn-secondary thumb-nav-prev" style="padding:0.4rem 0.8rem;">&larr; 이전</button>
      <span class="thumb-nav-info" style="font-size:0.9rem;color:var(--text-secondary,#64748b);min-width:120px;text-align:center;"></span>
      <button class="btn btn-secondary thumb-nav-next" style="padding:0.4rem 0.8rem;">다음 &rarr;</button>
    `;

    nav.querySelector('.thumb-nav-prev').addEventListener('click', () => {
      if (_thumbCurrentStart > 1) {
        const newStart = Math.max(1, _thumbCurrentStart - PAGE_SIZE);
        renderPageRange(newStart);
      }
    });

    nav.querySelector('.thumb-nav-next').addEventListener('click', () => {
      if (_thumbCurrentStart + PAGE_SIZE <= _thumbTotalPages) {
        renderPageRange(_thumbCurrentStart + PAGE_SIZE);
      }
    });

    return nav;
  }

  /**
   * 지정 범위의 페이지 렌더링
   */
  async function renderPageRange(startPage) {
    // 현재 보이는 페이지의 선택 상태 저장 (extract 모드)
    saveCurrentSelections();

    _thumbCurrentStart = startPage;
    _thumbContainer.innerHTML = '';

    const endPage = Math.min(startPage + PAGE_SIZE - 1, _thumbTotalPages);

    for (let i = startPage; i <= endPage; i++) {
      const page = await _thumbPdf.getPage(i);
      const viewport = page.getViewport({ scale: 0.5 });

      const card = document.createElement('div');
      card.className = 'thumb-card';
      card.dataset.pageNum = i;

      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;

      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;

      card.appendChild(canvas);

      // 체크박스 (extract 모드)
      if (_thumbOptions.selectable) {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'thumb-checkbox';
        cb.dataset.pageNum = i;

        // 저장된 선택 상태 복원
        const isSelected = _selectionState.get(i) !== false;
        cb.checked = isSelected;
        if (isSelected) card.classList.add('selected');

        cb.addEventListener('change', () => {
          card.classList.toggle('selected', cb.checked);
          _selectionState.set(i, cb.checked);
        });

        card.appendChild(cb);
      }

      // 회전 버튼 (rotate 모드)
      if (_thumbOptions.rotatable) {
        const rotBtn = document.createElement('button');
        rotBtn.className = 'thumb-rotate-btn';
        rotBtn.textContent = '\u21BB';
        rotBtn.title = '90\u00B0 \uD68C\uC804';
        rotBtn.dataset.pageNum = i;
        rotBtn.dataset.rotation = '0';

        rotBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          let current = parseInt(rotBtn.dataset.rotation) || 0;
          current = (current + 90) % 360;
          rotBtn.dataset.rotation = current;
          canvas.style.transform = `rotate(${current}deg)`;
        });

        card.appendChild(rotBtn);
      }

      // 드래그 가능 (reorder 모드)
      if (_thumbOptions.draggable) {
        card.setAttribute('draggable', 'true');
      }

      const label = document.createElement('div');
      label.className = 'thumb-label';
      label.textContent = `${i} / ${_thumbTotalPages}`;
      card.appendChild(label);

      _thumbContainer.appendChild(card);
    }

    // 네비게이션 업데이트
    updateThumbNav(startPage, endPage);
  }

  /**
   * 현재 보이는 체크박스의 선택 상태를 Map에 저장
   */
  function saveCurrentSelections() {
    if (!_thumbOptions.selectable || !_thumbContainer) return;
    const checkboxes = _thumbContainer.querySelectorAll('.thumb-checkbox');
    checkboxes.forEach(cb => {
      const pageNum = parseInt(cb.dataset.pageNum);
      _selectionState.set(pageNum, cb.checked);
    });
  }

  /**
   * 네비게이션 정보 업데이트
   */
  function updateThumbNav(startPage, endPage) {
    if (!_thumbNavEl) return;

    const info = _thumbNavEl.querySelector('.thumb-nav-info');
    info.textContent = `${startPage}-${endPage} / ${_thumbTotalPages}`;

    const prevBtn = _thumbNavEl.querySelector('.thumb-nav-prev');
    const nextBtn = _thumbNavEl.querySelector('.thumb-nav-next');
    prevBtn.disabled = startPage <= 1;
    nextBtn.disabled = endPage >= _thumbTotalPages;
  }

  /**
   * 모든 페이지의 선택 상태 반환 (extract 모드용)
   * 현재 DOM에 보이는 것 + 저장된 상태 결합
   * @returns {number[]} 선택된 페이지 번호 배열 (1-indexed)
   */
  function getSelectedPages() {
    // 현재 보이는 상태를 먼저 저장
    saveCurrentSelections();

    const selected = [];
    for (const [pageNum, isSelected] of _selectionState) {
      if (isSelected) selected.push(pageNum);
    }
    return selected.sort((a, b) => a - b);
  }

  // === 대형 미리보기 + 영역 선택 ===

  let _pdfDoc = null;
  let _currentPage = 1;
  let _totalPages = 0;
  let _selectedRegion = null;
  let _isDragging = false;
  let _dragStart = null;
  let _container = null;
  let _canvas = null;
  let _overlay = null;

  /**
   * PDF 한 페이지를 큰 사이즈로 렌더링하고 영역 선택 오버레이 추가
   * @param {string} url - PDF URL
   * @param {HTMLElement} container - 컨테이너
   * @param {number} pageNum - 페이지 번호
   * @returns {Promise<number>} 총 페이지 수
   */
  async function renderLargePreview(url, container, pageNum = 1) {
    await init();
    _container = container;

    if (!_pdfDoc) {
      const loadingTask = pdfjsLib.getDocument(url);
      _pdfDoc = await loadingTask.promise;
      _totalPages = _pdfDoc.numPages;
    }

    _currentPage = Math.max(1, Math.min(pageNum, _totalPages));

    const page = await _pdfDoc.getPage(_currentPage);
    const viewport = page.getViewport({ scale: 1.5 });

    container.innerHTML = '';

    // 미리보기 래퍼
    const wrapper = document.createElement('div');
    wrapper.className = 'large-preview-wrapper';
    wrapper.style.position = 'relative';
    wrapper.style.display = 'inline-block';

    // 캔버스
    _canvas = document.createElement('canvas');
    _canvas.width = viewport.width;
    _canvas.height = viewport.height;
    _canvas.style.display = 'block';
    _canvas.style.maxWidth = '100%';
    _canvas.style.height = 'auto';

    const ctx = _canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    wrapper.appendChild(_canvas);

    // 오버레이 캔버스 (영역 선택용)
    _overlay = document.createElement('canvas');
    _overlay.className = 'region-selector';
    _overlay.width = viewport.width;
    _overlay.height = viewport.height;
    _overlay.style.position = 'absolute';
    _overlay.style.top = '0';
    _overlay.style.left = '0';
    _overlay.style.width = '100%';
    _overlay.style.height = 'auto';
    _overlay.style.cursor = 'crosshair';

    wrapper.appendChild(_overlay);
    container.appendChild(wrapper);

    // 페이지 네비게이션
    const nav = document.createElement('div');
    nav.className = 'page-nav';
    nav.innerHTML = `
      <button class="btn btn-secondary page-nav-btn" id="prev-page-btn">&larr; 이전</button>
      <span class="page-nav-info">${_currentPage} / ${_totalPages}</span>
      <button class="btn btn-secondary page-nav-btn" id="next-page-btn">다음 &rarr;</button>
    `;
    container.appendChild(nav);

    // 네비게이션 이벤트
    nav.querySelector('#prev-page-btn').addEventListener('click', () => {
      if (_currentPage > 1) {
        renderLargePreview(url, container, _currentPage - 1);
        if (_selectedRegion) drawSelectionRect();
      }
    });
    nav.querySelector('#next-page-btn').addEventListener('click', () => {
      if (_currentPage < _totalPages) {
        renderLargePreview(url, container, _currentPage + 1);
        if (_selectedRegion) drawSelectionRect();
      }
    });

    // 마우스 이벤트로 영역 선택
    setupRegionSelection(_overlay);

    // 기존 선택 영역이 있으면 다시 그리기
    if (_selectedRegion) {
      drawSelectionRect();
    }

    return _totalPages;
  }

  function setupRegionSelection(overlay) {
    overlay.addEventListener('mousedown', (e) => {
      const rect = overlay.getBoundingClientRect();
      _isDragging = true;
      _dragStart = {
        x: (e.clientX - rect.left) / rect.width,
        y: (e.clientY - rect.top) / rect.height
      };
      _selectedRegion = null;
      clearOverlay();
    });

    overlay.addEventListener('mousemove', (e) => {
      if (!_isDragging) return;
      const rect = overlay.getBoundingClientRect();
      const currentX = (e.clientX - rect.left) / rect.width;
      const currentY = (e.clientY - rect.top) / rect.height;

      // 임시 사각형 그리기
      const x = Math.min(_dragStart.x, currentX);
      const y = Math.min(_dragStart.y, currentY);
      const w = Math.abs(currentX - _dragStart.x);
      const h = Math.abs(currentY - _dragStart.y);

      drawTempRect(x, y, w, h);
    });

    overlay.addEventListener('mouseup', (e) => {
      if (!_isDragging) return;
      _isDragging = false;

      const rect = overlay.getBoundingClientRect();
      const endX = (e.clientX - rect.left) / rect.width;
      const endY = (e.clientY - rect.top) / rect.height;

      const x = Math.max(0, Math.min(_dragStart.x, endX));
      const y = Math.max(0, Math.min(_dragStart.y, endY));
      const w = Math.min(Math.abs(endX - _dragStart.x), 1 - x);
      const h = Math.min(Math.abs(endY - _dragStart.y), 1 - y);

      if (w > 0.01 && h > 0.01) {
        _selectedRegion = { x, y, width: w, height: h };
        drawSelectionRect();
      } else {
        _selectedRegion = null;
        clearOverlay();
      }
    });

    overlay.addEventListener('mouseleave', () => {
      if (_isDragging) {
        _isDragging = false;
        if (_selectedRegion) drawSelectionRect();
      }
    });
  }

  function drawTempRect(x, y, w, h) {
    if (!_overlay) return;
    const ctx = _overlay.getContext('2d');
    const cw = _overlay.width;
    const ch = _overlay.height;

    ctx.clearRect(0, 0, cw, ch);

    // 반투명 파란색 채우기
    ctx.fillStyle = 'rgba(79, 70, 229, 0.15)';
    ctx.fillRect(x * cw, y * ch, w * cw, h * ch);

    // 테두리
    ctx.strokeStyle = 'rgba(79, 70, 229, 0.8)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 3]);
    ctx.strokeRect(x * cw, y * ch, w * cw, h * ch);
    ctx.setLineDash([]);
  }

  function drawSelectionRect() {
    if (!_selectedRegion || !_overlay) return;
    const { x, y, width, height } = _selectedRegion;
    const ctx = _overlay.getContext('2d');
    const cw = _overlay.width;
    const ch = _overlay.height;

    ctx.clearRect(0, 0, cw, ch);

    // 바깥 어둡게
    ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.fillRect(0, 0, cw, ch);

    // 선택 영역은 밝게 (지우기)
    ctx.clearRect(x * cw, y * ch, width * cw, height * ch);

    // 선택 영역 반투명 파란색
    ctx.fillStyle = 'rgba(79, 70, 229, 0.1)';
    ctx.fillRect(x * cw, y * ch, width * cw, height * ch);

    // 테두리
    ctx.strokeStyle = '#4f46e5';
    ctx.lineWidth = 2;
    ctx.strokeRect(x * cw, y * ch, width * cw, height * ch);
  }

  function clearOverlay() {
    if (!_overlay) return;
    const ctx = _overlay.getContext('2d');
    ctx.clearRect(0, 0, _overlay.width, _overlay.height);
  }

  /**
   * 선택된 영역의 상대 좌표 반환
   * @returns {{ x: number, y: number, width: number, height: number } | null}
   */
  function getSelectedRegion() {
    return _selectedRegion;
  }

  /**
   * 현재 미리보기 중인 페이지 번호
   * @returns {number}
   */
  function getCurrentPage() {
    return _currentPage;
  }

  /**
   * 대형 미리보기 상태 리셋
   */
  function resetLargePreview() {
    _pdfDoc = null;
    _currentPage = 1;
    _totalPages = 0;
    _selectedRegion = null;
    _isDragging = false;
    _dragStart = null;
    _container = null;
    _canvas = null;
    _overlay = null;
  }

  /**
   * 썸네일 상태 리셋
   */
  function resetThumbnails() {
    _thumbPdf = null;
    _thumbTotalPages = 0;
    _thumbContainer = null;
    _thumbOptions = {};
    _thumbCurrentStart = 1;
    _thumbUrl = null;
    _selectionState.clear();
    if (_thumbNavEl && _thumbNavEl.parentElement) {
      _thumbNavEl.parentElement.removeChild(_thumbNavEl);
    }
    _thumbNavEl = null;
  }

  return {
    renderThumbnails,
    init,
    renderLargePreview,
    getSelectedRegion,
    getCurrentPage,
    resetLargePreview,
    getSelectedPages,
    resetThumbnails
  };
})();
