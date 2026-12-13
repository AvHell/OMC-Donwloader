/**
 * main-queue.js
 * Gestión de la cola de descargas y renderizado de la UI.
 *
 * DISEÑO (rendimiento)
 * - Los eventos de los botones se resuelven por delegación sobre #queue-list,
 *   ligada una única vez en init(): no se reinstalan listeners en cada render.
 * - El progreso de una descarga NO re-renderiza la lista completa. Se parchean
 *   sólo los nodos afectados (barra + estado + velocidad) y como máximo una vez
 *   por frame con requestAnimationFrame.
 * - Un único punto de verdad para el estado de los botones (play / limpiar cola).
 */

const QueueManager = (() => {
  let queue = [];
  let api = null;
  let elements = {};
  let eventsBound = false;

  const pendingPatches = new Set();
  let patchScheduled = false;

  function escapeMarkup(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[character]);
  }

  function getThumbnailUrl(value) {
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol)) return url.href;
    } catch (err) {
      return OMC.utils.DEFAULT_THUMBNAIL;
    }
    return OMC.utils.DEFAULT_THUMBNAIL;
  }

  function clampPercent(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0;
    return Math.min(100, Math.max(0, number));
  }

  // ============================================================
  //  INICIALIZACIÓN
  // ============================================================
  function init(apiRef, domElements) {
    api = apiRef;
    elements = domElements;
    if (!elements.queueList) {
      console.warn('⚠️ queueList no encontrado, el renderizado no funcionará');
    }
    bindDelegatedEvents();
    render();

    const clearBtn = document.getElementById('btn-clear-queue');
    if (clearBtn) clearBtn.disabled = true;
  }

  function bindDelegatedEvents() {
    if (eventsBound) return;
    eventsBound = true;

    if (elements.queueList) {
      elements.queueList.addEventListener('click', onQueueClick);
    }

    const clearBtn = document.getElementById('btn-clear-queue');
    if (clearBtn) clearBtn.addEventListener('click', clearQueue);
  }

  function onQueueClick(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const id = button.dataset.id;
    if (!id) return;

    const item = queue.find(entry => entry.id === id);
    if (!item) return;

    if (button.classList.contains('edit-btn')) {
      ModalManager.openEdit(item);
      return;
    }
    if (button.classList.contains('folder-btn')) {
      openItemFolder(item);
      return;
    }
    if (button.classList.contains('delete-btn')) {
      deleteItem(id);
    }
  }

  function openItemFolder(item) {
    if (!item.finalPath) {
      Toast.warning('Carpeta no disponible', 'La descarga aún no se ha completado o la ruta no es válida.');
      return;
    }
    const separator = item.finalPath.includes('\\') ? '\\' : '/';
    const parts = item.finalPath.split(separator);
    parts.pop();
    const folder = parts.join(separator) || '.';
    api.shell.openPath(folder).catch(() => {
      Toast.error('No se pudo abrir la carpeta', 'Comprueba que la ruta siga existiendo en el disco.');
    });
  }

  function getQueue() {
    return queue;
  }

  // ============================================================
  //  ESTADO DE BOTONES
  // ============================================================
  function refreshButtons() {
    const clearBtn = document.getElementById('btn-clear-queue');
    if (clearBtn) clearBtn.disabled = queue.length === 0;
    if (elements.btnStart) {
      elements.btnStart.disabled = !queue.some(item => !item.isCompleted && !item.isDownloading);
    }
  }

  function updateQueueCount() {
    if (!elements.queueCount) return;
    if (queue.length === 0) {
      elements.queueCount.textContent = 'Sin elementos';
      return;
    }
    const pending = queue.filter(item => !item.isCompleted).length;
    const done = queue.length - pending;
    const parts = [`${pending} pendiente${pending === 1 ? '' : 's'}`];
    if (done > 0) parts.push(`${done} completado${done === 1 ? '' : 's'}`);
    elements.queueCount.textContent = parts.join(' · ');
  }

  // ============================================================
  //  OPERACIONES
  // ============================================================
  function addItem(itemData) {
    const duplicated = queue.some(entry => entry.url === itemData.url && !entry.isCompleted);
    if (duplicated) {
      Toast.error('Enlace duplicado', 'Este enlace ya está en la cola y todavía no se ha completado.');
      console.warn(`⚠️ Enlace duplicado: ${itemData.url}`);
      return false;
    }

    if (Array.isArray(itemData.chapters)) {
      itemData.chapters = itemData.chapters.map(chapter => ({
        ...chapter,
        isSelected: chapter.isSelected !== undefined ? chapter.isSelected : true,
      }));
    }

    const newItem = {
      id: OMC.utils.generateId(),
      ...itemData,
      progress: 0,
      status: 'En cola',
      isDownloading: false,
      isCompleted: false,
      finalPath: '',
    };

    console.log('📦 Nuevo elemento en la cola:', {
      id: newItem.id,
      title: newItem.title,
      chapters: newItem.chapters?.length || 0,
      splitChapters: newItem.splitChapters,
    });

    queue.push(newItem);
    render();
    refreshButtons();
    Toast.success('Añadido a la cola', 'El elemento quedó listo para descargar.');
    return true;
  }

  function updateItem(id, newData) {
    const index = queue.findIndex(entry => entry.id === id);
    if (index === -1) return false;
    queue[index] = { ...queue[index], ...newData };
    render();
    console.log(`📝 Elemento actualizado: ${queue[index].title || 'Sin título'}`);
    return true;
  }

  function deleteItem(id) {
    const item = queue.find(entry => entry.id === id);
    if (!item) return;

    Toast.confirm(
      '¿Quitar de la cola?',
      `Se eliminará "${item.title || 'este elemento'}" de la lista. El archivo descargado no se borra.`,
      'Quitar', 'Cancelar'
    ).then(result => {
      if (!result.isConfirmed) return;
      queue = queue.filter(entry => entry.id !== id);
      render();
      refreshButtons();
      Toast.show('Elemento retirado de la cola.', 'success');
      console.log(`🗑️ Elemento eliminado: ${item.title || 'Sin título'}`);
    });
  }

  function clearQueue() {
    if (queue.length === 0) return;
    if (queue.some(item => item.isDownloading)) {
      Toast.warning('No se puede limpiar', 'Hay descargas en curso. Espera a que terminen.');
      return;
    }
    Toast.confirm(
      '¿Limpiar toda la cola?',
      'Se eliminarán de la lista todos los elementos pendientes y completados.',
      'Limpiar', 'Cancelar'
    ).then(result => {
      if (!result.isConfirmed) return;
      queue = [];
      render();
      refreshButtons();
      Toast.show('🧹 Cola limpiada.', 'info');
      console.log('🧹 Cola limpiada completamente');
    });
  }

  // ============================================================
  //  RENDER
  // ============================================================
  function statusColor(item) {
    if (item.isCompleted) return 'var(--color-success)';
    if (item.isDownloading) return 'var(--color-warning)';
    return 'var(--text-dim)';
  }

  function statusIcon(item) {
    if (item.isCompleted) return 'fa-check-circle';
    if (item.isDownloading) return 'fa-spinner fa-spin';
    return 'fa-clock';
  }

  function renderItem(item) {
    const progress = clampPercent(item.progress);
    const chaptersCount = item.chapters?.filter(chapter => chapter.isSelected).length || 0;
    const playlistCount = item.entries?.length || 0;
    const itemId = escapeMarkup(item.id);
    const tags = [];

    tags.push(`<span class="meta-tag format"><i class="fas fa-music" aria-hidden="true"></i> MP3 · 320 kbps</span>`);
    if (item.isPlaylist && playlistCount > 0) {
      tags.push(`<span class="meta-tag chapters"><i class="fas fa-list" aria-hidden="true"></i> Playlist · ${playlistCount} pistas</span>`);
    }
    if (chaptersCount > 0) {
      tags.push(`<span class="meta-tag chapters"><i class="fas fa-scissors" aria-hidden="true"></i> ${chaptersCount} pistas</span>`);
    }

    return `
      <div class="queue-item" data-id="${itemId}">
        <div class="thumbnail" style="background-image: url(&quot;${escapeMarkup(getThumbnailUrl(item.thumbnailUrl))}&quot;);">
          ${item.isCompleted ? '<div class="completed-badge"><i class="fas fa-check" aria-hidden="true"></i></div>' : ''}
        </div>
        <div class="item-info">
          <div class="item-title">${escapeMarkup(item.title || 'Sin título')}</div>
          <div class="item-artist"><i class="fas fa-user" aria-hidden="true"></i> ${escapeMarkup(item.artist || 'Desconocido')}</div>
          <div class="item-meta">
            <span class="meta-tag duration"><i class="far fa-clock" aria-hidden="true"></i> ${escapeMarkup(item.duration || '--:--')}</span>
            ${tags.join('')}
          </div>
        </div>
        <div class="item-progress">
          <div class="progress-status" style="color:${statusColor(item)}">
            <i class="fas ${statusIcon(item)}" aria-hidden="true"></i> ${escapeMarkup(item.status || 'En cola')}
          </div>
          <div class="progress-bar-bg">
            <div class="progress-bar-fill" style="width:${progress}%;"></div>
          </div>
          <div class="progress-extra">${escapeMarkup(item.speed || '')} ${item.eta ? `ETA ${escapeMarkup(item.eta)}` : ''}</div>
        </div>
        <div class="item-actions">
          ${(!item.isCompleted && !item.isDownloading) ? `<button class="edit-btn" type="button" data-id="${itemId}" title="Editar metadatos" aria-label="Editar metadatos"><i class="fas fa-pencil-alt" aria-hidden="true"></i></button>` : ''}
          ${item.isCompleted ? `<button class="folder-btn" type="button" data-id="${itemId}" title="Abrir carpeta" aria-label="Abrir carpeta"><i class="fas fa-folder-open" aria-hidden="true"></i></button>` : ''}
          <button class="delete-btn danger" type="button" data-id="${itemId}" title="Quitar de la cola" aria-label="Quitar de la cola"><i class="fas fa-times-circle" aria-hidden="true"></i></button>
        </div>
      </div>
    `;
  }

  function render() {
    if (!elements.queueList) return;

    if (queue.length === 0) {
      elements.queueList.innerHTML = `
        <div class="empty-state">
          <i class="fas fa-cloud-download-alt" aria-hidden="true"></i>
          <p>Tu cola está vacía</p>
          <span>Pulsa «Nuevo» para añadir enlaces de YouTube o Bandcamp</span>
        </div>
      `;
    } else {
      elements.queueList.innerHTML = queue.map(renderItem).join('');
    }

    updateQueueCount();
    updateProgress();
  }

  // ============================================================
  //  PROGRESO (parche incremental, sin re-render)
  // ============================================================
  function schedulePatch(id) {
    pendingPatches.add(id);
    if (patchScheduled) return;
    patchScheduled = true;
    requestAnimationFrame(() => {
      patchScheduled = false;
      const ids = [...pendingPatches];
      pendingPatches.clear();
      ids.forEach(patchItem);
    });
  }

  function patchItem(id) {
    const item = queue.find(entry => entry.id === id);
    if (!item || !elements.queueList) return;

    const root = elements.queueList.querySelector(`.queue-item[data-id="${id}"]`);
    if (!root) {
      // El DOM no refleja el estado (p. ej. item nuevo): render completo una vez
      render();
      return;
    }

    const fill = root.querySelector('.progress-bar-fill');
    if (fill) fill.style.width = clampPercent(item.progress) + '%';

    const status = root.querySelector('.progress-status');
    if (status) {
      status.style.color = statusColor(item);
      status.innerHTML = `<i class="fas ${statusIcon(item)}" aria-hidden="true"></i> ${escapeMarkup(item.status || 'En cola')}`;
    }

    const extra = root.querySelector('.progress-extra');
    if (extra) {
      const extraText = [item.speed, item.eta ? `ETA ${item.eta}` : ''].filter(Boolean).join(' ');
      if (extra.textContent !== extraText) extra.textContent = extraText;
    }
  }

  function updateProgress(forceValue) {
    const { totalProgressText, totalProgressBar } = elements;
    if (!totalProgressText || !totalProgressBar) return;

    const value = forceValue !== undefined
      ? clampPercent(forceValue)
      : (queue.length === 0
        ? 0
        : queue.reduce((sum, item) => sum + clampPercent(item.progress), 0) / queue.length);

    totalProgressText.textContent = Math.round(value) + '%';
    totalProgressBar.style.width = value + '%';
  }

  function updateItemProgress(id, progress, status) {
    const item = queue.find(entry => entry.id === id);
    if (!item) return;
    item.progress = clampPercent(progress);
    if (status) item.status = status;
    schedulePatch(id);
    updateProgress();
  }

  // ============================================================
  //  EXPOSICIÓN
  // ============================================================
  return {
    init,
    getQueue,
    addItem,
    deleteItem,
    updateItem,
    render,
    updateProgress,
    updateItemProgress,
    clearQueue,
  };
})();

window.OMC = window.OMC || {};
window.OMC.queue = QueueManager;
