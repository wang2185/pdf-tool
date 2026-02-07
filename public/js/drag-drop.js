/**
 * 드래그앤드롭 로직
 * - 파일 드롭 (업로드)
 * - 페이지 썸네일 재정렬
 */
const DragDrop = (() => {
  /**
   * 파일 드롭존 초기화
   * @param {HTMLElement} dropZone
   * @param {Function} onFiles - (FileList) => void
   */
  function initFileDropZone(dropZone, onFiles) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });

    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('drag-over');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');

      const files = [];
      for (const file of e.dataTransfer.files) {
        if (file.type === 'application/pdf') {
          files.push(file);
        }
      }

      if (files.length > 0) {
        onFiles(files);
      }
    });
  }

  /**
   * 썸네일 재정렬 드래그 초기화
   * @param {HTMLElement} container - .thumbnails-grid
   */
  function initPageReorder(container) {
    let dragItem = null;
    let placeholder = null;

    container.addEventListener('dragstart', (e) => {
      const card = e.target.closest('.thumb-card');
      if (!card) return;

      dragItem = card;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';

      // placeholder 생성
      placeholder = document.createElement('div');
      placeholder.className = 'drag-placeholder';

      requestAnimationFrame(() => {
        card.style.display = 'none';
        container.insertBefore(placeholder, card.nextSibling);
      });
    });

    container.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';

      const afterElement = getDragAfterElement(container, e.clientX, e.clientY);
      if (afterElement && placeholder) {
        container.insertBefore(placeholder, afterElement);
      } else if (placeholder) {
        container.appendChild(placeholder);
      }
    });

    container.addEventListener('dragend', () => {
      if (dragItem && placeholder) {
        dragItem.classList.remove('dragging');
        dragItem.style.display = '';
        container.insertBefore(dragItem, placeholder);
        placeholder.remove();
        placeholder = null;
        dragItem = null;
      }
    });
  }

  function getDragAfterElement(container, x, y) {
    const cards = [...container.querySelectorAll('.thumb-card:not(.dragging)')];

    let closest = null;
    let closestDist = Infinity;

    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dist = Math.hypot(x - cx, y - cy);

      // 마우스 위치보다 뒤에 있는 요소 중 가장 가까운 것
      if (y < cy + rect.height / 2 && dist < closestDist) {
        closestDist = dist;
        closest = card;
      }
    }

    return closest;
  }

  /**
   * 컨테이너의 현재 페이지 순서 반환
   * @param {HTMLElement} container
   * @returns {number[]} 1-indexed 페이지 번호 배열
   */
  function getPageOrder(container) {
    const cards = container.querySelectorAll('.thumb-card');
    return Array.from(cards).map(card => parseInt(card.dataset.pageNum));
  }

  return { initFileDropZone, initPageReorder, getPageOrder };
})();
