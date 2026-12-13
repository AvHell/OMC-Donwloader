/**
 * main-modal.js
 * GESTIÓN DE MODALES: Agregar (bulk), editar metadatos y capítulos.
 *
 * DISEÑO (rendimiento y claridad)
 * - El modal de "Añadir" se construye UNA sola vez por apertura. Los cambios de
 *   estado sólo repintan la lista de previsualizaciones (#preview-list), por lo
 *   que el textarea nunca pierde el foco ni se reinstalan listeners por tecla.
 * - Todos los eventos se resuelven por delegación sobre #modal-content, ligada
 *   una única vez en init(); no se acumulan handlers en cada render.
 * - Procesar un enlace individual no bloquea la interfaz con el overlay global:
 *   la propia tarjeta muestra su estado de carga.
 * - "Separar en pistas" es un grupo de radio buttons nativo (accesible), no un
 *   submenú desplegable: menos clics y estado siempre visible.
 *
 * FUNCIONALIDADES CONSERVADAS
 * - Previsualización bajo demanda con botón "Procesar" por enlace
 * - Playlists se añaden como un solo bloque (con sus pistas)
 * - Capítulos manuales colapsables con validación estricta
 * - Editor de capítulos para dividir manualmente
 * - Portada personalizada
 * - Modal de edición con tabla de capítulos / pistas
 */

// ============================================================
//  HELPERS GLOBALES
// ============================================================
function omcDefaultThumbnail() {
  return (window.OMC && OMC.utils && OMC.utils.DEFAULT_THUMBNAIL) ||
    'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="120" height="68" viewBox="0 0 120 68"%3E%3Crect width="120" height="68" fill="%23131d18"/%3E%3Ctext x="50%25" y="50%25" font-family="Arial" font-size="14" fill="%23555" text-anchor="middle" dy=".3em"%3ESin imagen%3C/text%3E%3C/svg%3E';
}

// Fallback de imágenes (reutilizable desde cualquier vista)
window.fixThumbnailError = function (img) {
  if (!img) return;
  const isPlaylist = img.dataset && img.dataset.isPlaylist === 'true';
  img.src = isPlaylist ? './playlist.png' : omcDefaultThumbnail();
  img.onerror = null;
};

// ============================================================
//  HELPER: Mostrar error con SweetAlert2 + Toast + Log
// ============================================================
window.showChapterError = function (title, message, details = '') {
  console.error(`❌ ${title}: ${message}`, details ? `\nDetalles: ${details}` : '');

  if (typeof Toast !== 'undefined') {
    Toast.error(title, message);
  }

  if (typeof Swal !== 'undefined') {
    Swal.fire({
      icon: 'error',
      title: title,
      html: `
        <div style="text-align:left; font-size:14px; line-height:1.6;">
          <p style="margin:0 0 10px 0;">${message}</p>
          ${details ? `
            <div style="background:rgba(0,0,0,0.25); border-radius:8px; padding:10px; margin-top:10px; font-family:'Fira Code',monospace; font-size:12px; white-space:pre-wrap; max-height:200px; overflow-y:auto; border:1px solid rgba(255,91,91,0.3);">
${details}
            </div>
          ` : ''}
          <p style="margin:12px 0 0 0; font-size:12px; color:rgba(227,234,230,0.6);">
            <strong>Formato correcto:</strong><br>
            <code style="background:rgba(0,0,0,0.35); padding:2px 6px; border-radius:4px;">MM:SS Título</code><br>
            <code style="background:rgba(0,0,0,0.35); padding:2px 6px; border-radius:4px;">HH:MM:SS Título</code><br>
            Ejemplo:<br>
            <code style="background:rgba(0,0,0,0.35); padding:2px 6px; border-radius:4px;">00:00 Intro</code><br>
            <code style="background:rgba(0,0,0,0.35); padding:2px 6px; border-radius:4px;">13:43 Everytime We Say Goodbye</code><br>
            <code style="background:rgba(0,0,0,0.35); padding:2px 6px; border-radius:4px;">01:13:43 But Not For Me</code>
          </p>
        </div>
      `,
      background: 'var(--color-background)',
      color: 'var(--color-text)',
      confirmButtonColor: 'var(--color-accent)',
      confirmButtonText: 'Entendido',
      width: 500,
    });
  }
};

window.showChapterWarning = function (title, message) {
  console.warn(`⚠️ ${title}: ${message}`);
  if (typeof Toast !== 'undefined') {
    Toast.warning(title, message);
  }
};

function escapeMarkup(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function safeThumbnailUrl(value, fallback) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : fallback;
  } catch (err) {
    return fallback;
  }
}

function getUrlSupportMessage(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return 'Solo se aceptan enlaces web HTTP o HTTPS.';
    const host = url.hostname.toLowerCase();
    if (host === 'spotify.com' || host.endsWith('.spotify.com')) {
      return 'El procesamiento de Spotify está desactivado; el audio no se descarga directamente desde Spotify.';
    }
    if (
      host === 'youtube.com' || host.endsWith('.youtube.com') ||
      host === 'youtu.be' || host === 'm.youtube.com' ||
      host === 'bandcamp.com' || host.endsWith('.bandcamp.com')
    ) return '';
    return 'Enlace no compatible. Usa YouTube o Bandcamp.';
  } catch (err) {
    return 'Enlace inválido. Comprueba que incluya https://';
  }
}

function basename(filePath) {
  return String(filePath || '').split(/[\\/]/).pop() || '';
}

const ModalManager = (() => {
  let api = null;
  let elements = {};
  let currentItem = createEmptyItem();
  let itemToEdit = null;
  let manualChaptersText = '';
  let previewItems = [];
  let urlDebounce = null;
  let eventsBound = false;
  let isFetching = false;

  function createEmptyItem() {
    return {
      url: '',
      title: '',
      artist: '',
      album: '',
      albumArtist: '',
      collaborators: '',
      genre: '',
      year: '',
      trackNumber: '',
      thumbnailUrl: '',
      duration: '',
      chapters: [],
      splitChapters: false,
      customCoverPath: '',
      isPlaylist: false,
      entries: [],
    };
  }

  // ============================================================
  //  INICIALIZACIÓN
  // ============================================================
  function init(apiRef, domElements) {
    api = apiRef;
    elements = domElements;
    bindDelegatedEvents();
    console.log('✅ ModalManager inicializado');
  }

  // ============================================================
  //  EVENTOS DELEGADOS (una sola vez por sesión)
  // ============================================================
  function bindDelegatedEvents() {
    if (eventsBound || !elements.modalContent) return;
    eventsBound = true;

    const content = elements.modalContent;
    content.addEventListener('click', onModalClick);
    content.addEventListener('change', onModalChange);
    content.addEventListener('input', onModalInput);
    // `error` no burbujea: se captura en fase de captura para todas las imágenes
    content.addEventListener('error', onModalImageError, true);

    if (elements.modalOverlay) {
      elements.modalOverlay.addEventListener('click', (event) => {
        if (event.target === elements.modalOverlay) closeModals();
      });
    }

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && elements.modalOverlay &&
          elements.modalOverlay.classList.contains('active')) {
        closeModals();
      }
    });
  }

  function onModalClick(event) {
    const target = event.target.closest('button');
    if (!target || !elements.modalContent.contains(target)) return;

    switch (target.id) {
      case 'modal-close-x':
      case 'modal-cancel':
        closeModals();
        return;
      case 'modal-add':
        addFromModal();
        return;
      case 'modal-save':
        saveEdit();
        return;
      case 'btn-add-cover':
        pickAddCover();
        return;
      case 'btn-manual-split':
        openManualEditor();
        return;
      case 'btn-cover':
        selectCoverFile();
        return;
      default:
        break;
    }

    if (target.classList.contains('process-btn')) {
      const index = parseInt(target.dataset.index, 10);
      if (!Number.isNaN(index)) processPreview(index);
      return;
    }
    if (target.classList.contains('retry-btn')) {
      const index = parseInt(target.dataset.index, 10);
      if (!Number.isNaN(index)) retryPreview(index);
      return;
    }
    if (target.classList.contains('delete-chapter')) {
      const row = target.closest('.chapter-row');
      if (row) {
        row.remove();
        renumberChapterRows();
      }
    }
  }

  function onModalChange(event) {
    const target = event.target;

    if (target.classList && target.classList.contains('preview-checkbox')) {
      const index = parseInt(target.dataset.index, 10);
      if (!Number.isNaN(index) && previewItems[index]) {
        previewItems[index].selected = target.checked;
        updateFooterInfo();
        console.log(`📋 Enlace ${index + 1} ${target.checked ? 'incluido' : 'excluido'}`);
      }
      return;
    }

    if (target.name === 'split-mode') {
      currentItem.splitChapters = target.value === 'split';
      updateFooterInfo();
      console.log(`✂️ Formato de salida: ${currentItem.splitChapters ? 'Separar en pistas' : 'Pista única'}`);
    }
  }

  function onModalInput(event) {
    const target = event.target;

    if (target.id === 'manual-chapters') {
      manualChaptersText = target.value;
      return;
    }

    if (target.id === 'add-url') {
      clearTimeout(urlDebounce);
      const value = target.value;
      urlDebounce = setTimeout(() => syncUrlsFromText(value), 400);
    }
  }

  function onModalImageError(event) {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.dataset.fallbackApplied === 'true') return;
    img.dataset.fallbackApplied = 'true';
    window.fixThumbnailError(img);
  }

  // ============================================================
  //  ABRIR MODAL DE AGREGAR
  // ============================================================
  function openAdd() {
    currentItem = createEmptyItem();
    manualChaptersText = '';
    previewItems = [];
    itemToEdit = null;
    showModal('add');
    console.log('📂 Modal de agregar abierto');
  }

  function showModal(type) {
    if (!elements.modalOverlay || !elements.modalContent) return;
    elements.modalOverlay.classList.add('active');
    elements.modalOverlay.setAttribute('aria-hidden', 'false');
    if (type === 'add') buildAddShell();
    else renderEditModal();
  }

  // ============================================================
  //  ESTRUCTURA DEL MODAL DE AGREGAR (se construye una sola vez)
  // ============================================================
  function buildAddShell() {
    const splitChecked = currentItem.splitChapters;

    elements.modalContent.innerHTML = `
      <div class="modal-header">
        <div class="modal-title-group">
          <span class="modal-eyebrow"><i class="fas fa-plus-circle"></i> Nueva descarga</span>
          <h2 id="modal-title">Añadir contenido a la cola</h2>
          <p>Pega los enlaces de YouTube o Bandcamp. Procesa cada tarjeta para revisar sus metadatos antes de confirmar el alta.</p>
        </div>
        <button id="modal-close-x" class="modal-close" type="button" title="Cerrar" aria-label="Cerrar">
          <i class="fas fa-times"></i>
        </button>
      </div>

      <div class="modal-body">
        <section class="modal-section">
          <div class="modal-section-head">
            <h3><span class="step-badge">1</span> Enlaces de origen</h3>
            <span class="modal-hint">YouTube · Bandcamp</span>
          </div>
          <textarea id="add-url" class="input input-textarea" rows="3" spellcheck="false"
            placeholder="https://www.youtube.com/watch?v=...&#10;https://artista.bandcamp.com/album/..."></textarea>
          <p class="field-hint">Un enlace por línea. Se admiten vídeos, playlists y álbumes; Spotify no está habilitado.</p>
        </section>

        <section class="modal-section">
          <div class="modal-section-head">
            <h3><span class="step-badge">2</span> Previsualización</h3>
            <span class="modal-hint" id="preview-count">Sin elementos</span>
          </div>
          <div class="preview-list" id="preview-list"></div>
        </section>

        <section class="modal-section">
          <div class="modal-section-head">
            <h3><span class="step-badge">3</span> Formato de salida</h3>
          </div>
          <div class="modal-toolbar">
            <div class="radio-group" role="radiogroup" aria-label="Formato de salida">
              <label class="radio-option">
                <input type="radio" name="split-mode" value="single" ${splitChecked ? '' : 'checked'}>
                <span class="radio-option-body">
                  <span class="radio-option-title"><i class="fas fa-file-audio"></i> Pista única</span>
                  <span class="radio-option-desc">Un solo MP3 con el audio completo del vídeo o del álbum.</span>
                </span>
              </label>
              <label class="radio-option">
                <input type="radio" name="split-mode" value="split" ${splitChecked ? 'checked' : ''}>
                <span class="radio-option-body">
                  <span class="radio-option-title"><i class="fas fa-scissors"></i> Separar en pistas</span>
                  <span class="radio-option-desc">Divide el audio con los capítulos del vídeo o con los que escribas abajo.</span>
                </span>
              </label>
            </div>
            <div class="modal-toolbar-actions">
              <button id="btn-manual-split" class="btn btn-secondary" type="button" title="Abrir el editor visual de capítulos">
                <i class="fas fa-pencil-alt"></i> Editor de capítulos
              </button>
              <button id="btn-add-cover" class="btn btn-secondary" type="button" title="Elegir una portada personalizada">
                <i class="fas fa-image"></i>
                <span id="add-cover-label">${currentItem.customCoverPath ? escapeMarkup(basename(currentItem.customCoverPath)) : 'Portada'}</span>
              </button>
            </div>
          </div>
        </section>

        <details class="modal-details" id="manual-chapters-details" ${manualChaptersText ? 'open' : ''}>
          <summary><i class="fas fa-keyboard"></i> Capítulos manuales (opcional)</summary>
          <textarea id="manual-chapters" class="input input-textarea" rows="4" spellcheck="false"
            placeholder="00:00 Intro&#10;03:26 Parte 1&#10;06:38 Parte 2">${escapeMarkup(manualChaptersText)}</textarea>
          <p class="field-hint">Formato: <strong>MM:SS Título</strong> o <strong>HH:MM:SS Título</strong>. Separadores admitidos: <code>-</code>, <code>–</code>, <code>—</code>. Ejemplo: <code>13:43 - Everytime We Say Goodbye</code>.</p>
        </details>
      </div>

      <div class="modal-footer">
        <span class="modal-footer-info" id="modal-footer-info">Sin elementos listos</span>
        <div class="modal-toolbar-actions">
          <button id="modal-cancel" class="btn btn-secondary" type="button">Cancelar</button>
          <button id="modal-add" class="btn btn-success" type="button"><i class="fas fa-plus"></i> Añadir a la cola</button>
        </div>
      </div>
    `;

    const urlField = document.getElementById('add-url');
    if (urlField) urlField.value = currentItem.url || '';
    renderPreviewList();
  }

  // ============================================================
  //  LISTA DE PREVISUALIZACIONES (único bloque que se repinta)
  // ============================================================
  function renderPreviewList() {
    const list = document.getElementById('preview-list');
    if (!list) return;

    if (previewItems.length === 0) {
      list.innerHTML = `
        <div class="preview-empty">
          <i class="fas fa-link"></i>
          <p>Aún no hay enlaces. Se listarán aquí en cuanto los pegues arriba.</p>
        </div>
      `;
    } else {
      list.innerHTML = previewItems.map((item, index) => previewItemMarkup(item, index)).join('');
    }

    updatePreviewCount();
    updateFooterInfo();
  }

  function previewItemMarkup(item, index) {
    const fallback = omcDefaultThumbnail();
    const data = item.data;
    const loading = Boolean(item.loading);
    const processed = Boolean(item.processed);
    const error = item.error || '';
    const selected = item.selected !== false;
    const isPlaylist = Boolean(data && data.isPlaylist);

    let thumb = fallback;
    if (data && typeof data.thumbnailUrl === 'string' && data.thumbnailUrl) {
      if (!/(default|hqdefault)\.jpg/i.test(data.thumbnailUrl)) {
        thumb = safeThumbnailUrl(data.thumbnailUrl, fallback);
      }
    }

    const title = (data && data.title)
      ? data.title
      : loading ? 'Obteniendo metadatos…'
        : processed ? 'Sin metadatos disponibles' : 'Sin procesar';

    const artist = (data && data.artist) || '';
    const duration = (data && data.duration) || '--:--';
    const chaptersCount = (data && Array.isArray(data.chapters)) ? data.chapters.length : 0;

    let actionBtn = '';
    if (loading) {
      actionBtn = '';
    } else if (error) {
      actionBtn = item.retryable === false
        ? ''
        : `<button class="btn btn-secondary retry-btn" type="button" data-index="${index}"><i class="fas fa-redo"></i> Reintentar</button>`;
    } else if (!processed) {
      actionBtn = `<button class="btn btn-secondary process-btn" type="button" data-index="${index}"><i class="fas fa-play"></i> Procesar</button>`;
    }

    const tracks = (isPlaylist && Array.isArray(data.entries) && data.entries.length)
      ? `
        <div class="preview-tracks">
          ${data.entries.slice(0, 6).map((entry, trackIndex) => `
            <div class="preview-track">
              <img src="${escapeMarkup(safeThumbnailUrl(entry && entry.thumbnail, thumb))}" alt="" loading="lazy">
              <span class="track-title">${trackIndex + 1}. ${escapeMarkup((entry && entry.title) || 'Pista sin título')}</span>
              <span>${escapeMarkup((entry && entry.artist) || '')}</span>
            </div>
          `).join('')}
          ${data.entries.length > 6 ? `<div class="preview-track"><span class="track-title">y ${data.entries.length - 6} pistas más…</span></div>` : ''}
        </div>
      `
      : '';

    return `
      <div class="preview-item${error ? ' has-error' : ''}" data-index="${index}">
        <input type="checkbox" class="preview-checkbox" data-index="${index}"
          aria-label="Incluir ${escapeMarkup(title)} en la cola"
          ${selected ? 'checked' : ''} ${processed ? '' : 'disabled'}>
        <div class="preview-thumb">
          <img class="thumbnail-img" src="${escapeMarkup(thumb)}" alt=""
            data-is-playlist="${isPlaylist}" loading="lazy">
        </div>
        <div class="preview-info">
          <div class="preview-title">
            ${escapeMarkup(title)}
            ${loading ? '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i>' : ''}
          </div>
          <div class="preview-meta">
            <span><i class="fas fa-user" aria-hidden="true"></i> ${escapeMarkup(artist || 'Desconocido')}</span>
            <span><i class="far fa-clock" aria-hidden="true"></i> ${escapeMarkup(duration)}</span>
            ${error ? `<span class="is-error"><i class="fas fa-exclamation-triangle" aria-hidden="true"></i> ${escapeMarkup(error)}</span>` : ''}
            ${isPlaylist ? `<span class="is-accent"><i class="fas fa-list" aria-hidden="true"></i> Playlist · ${data.entries ? data.entries.length : '?'} pistas</span>` : ''}
            ${(!isPlaylist && chaptersCount > 0) ? `<span class="is-accent"><i class="fas fa-scissors" aria-hidden="true"></i> ${chaptersCount} capítulos</span>` : ''}
          </div>
          ${tracks}
        </div>
        <div class="preview-actions">${actionBtn}</div>
      </div>
    `;
  }

  function updatePreviewCount() {
    const counter = document.getElementById('preview-count');
    if (!counter) return;
    const total = previewItems.length;
    counter.textContent = total === 0 ? 'Sin elementos' : `${total} enlace${total === 1 ? '' : 's'}`;
  }

  function updateFooterInfo() {
    const info = document.getElementById('modal-footer-info');
    if (!info) return;
    const ready = previewItems.filter(item => item.selected !== false && item.processed && !item.error && item.data).length;
    const pending = previewItems.filter(item => !item.processed).length;
    const parts = [`${ready} listo${ready === 1 ? '' : 's'}`];
    if (pending > 0) parts.push(`${pending} sin procesar`);
    parts.push(currentItem.splitChapters ? 'Separar en pistas' : 'Pista única');
    info.textContent = parts.join(' · ');
  }

  // ============================================================
  //  SINCRONIZAR URLs DEL TEXTAREA CON LA LISTA
  // ============================================================
  function createPreviewItem(url) {
    const supportError = getUrlSupportMessage(url);
    return {
      url,
      data: null,
      error: supportError || null,
      selected: !supportError,
      loading: false,
      processed: Boolean(supportError),
      retryable: !supportError,
    };
  }

  function syncUrlsFromText(rawText) {
    const urls = [...new Set(
      String(rawText || '').split('\n').map(line => line.trim()).filter(Boolean)
    )];

    const previous = new Map(previewItems.map(item => [item.url, item]));
    let blocked = 0;
    const next = urls.map(url => {
      if (previous.has(url)) return previous.get(url);
      const item = createPreviewItem(url);
      if (item.retryable === false) blocked++;
      return item;
    });

    const added = next.length - previous.size;
    previewItems = next;
    currentItem.url = urls.join('\n');

    if (blocked > 0) {
      Toast.show('Algunos enlaces no se procesarán: sólo se admite YouTube y Bandcamp.', 'warning');
    }

    renderPreviewList();
    if (added > 0) {
      console.log(`🔗 ${added} enlace(s) nuevo(s) detectado(s)`);
    }
  }

  // ============================================================
  //  PROCESAR UN PREVIEW INDIVIDUAL (BAJO DEMANDA)
  // ============================================================
  async function processPreview(index) {
    const item = previewItems[index];
    if (!item || item.loading) return;
    if (item.processed && !item.error) return;

    const supportError = getUrlSupportMessage(item.url);
    if (supportError) {
      item.error = supportError;
      item.processed = true;
      item.selected = false;
      item.retryable = false;
      renderPreviewList();
      return;
    }

    item.loading = true;
    item.error = null;
    renderPreviewList();

    try {
      console.log(`🔍 Procesando: ${item.url}`);
      const data = await api.ytdlp.getMetadata(item.url);
      item.data = data;
      item.processed = true;
      item.error = null;
      console.log(`✅ Metadatos obtenidos: ${data.title}`);
      console.log(`   Duración: ${data.duration} | Artista: ${data.artist || 'N/A'} | Playlist: ${data.isPlaylist || false}`);
    } catch (err) {
      item.processed = true;
      item.error = err.message || 'No se pudieron obtener los metadatos';
      console.error(`❌ Error procesando ${item.url}:`, err);
    } finally {
      item.loading = false;
      renderPreviewList();
    }
  }

  // ============================================================
  //  FETCH PREVIEWS (procesamiento múltiple)
  // ============================================================
  async function fetchPreviews(urls) {
    if (isFetching || !Array.isArray(urls) || urls.length === 0) return;
    isFetching = true;

    if (typeof window.showLoading === 'function') {
      window.showLoading(true, 'Obteniendo metadatos...', 0);
    }

    const urlsSet = new Set(urls);
    previewItems = previewItems.map(item =>
      urlsSet.has(item.url) ? { ...item, loading: true, error: null } : item
    );
    renderPreviewList();

    const total = urls.length;
    let completed = 0;

    await Promise.all(urls.map(async (url) => {
      const index = previewItems.findIndex(item => item.url === url);
      try {
        const data = await api.ytdlp.getMetadata(url);
        if (index !== -1) {
          previewItems[index].data = data;
          previewItems[index].processed = true;
          previewItems[index].error = null;
          previewItems[index].selected = true;
        }
      } catch (err) {
        if (index !== -1) {
          previewItems[index].processed = true;
          previewItems[index].error = err.message || 'No se pudieron obtener los metadatos';
        }
        console.error(`❌ Error en preview de ${url}:`, err);
      } finally {
        if (index !== -1) previewItems[index].loading = false;
        completed++;
        if (typeof window.updateLoadingProgress === 'function') {
          window.updateLoadingProgress((completed / total) * 100, `Obteniendo metadatos (${completed}/${total})`);
        }
        renderPreviewList();
      }
    }));

    isFetching = false;
    if (typeof window.showLoading === 'function') window.showLoading(false);
    console.log(`📊 Previsualización completada: ${previewItems.length} elementos`);
  }

  function retryPreview(index) {
    const item = previewItems[index];
    if (!item) return;
    item.loading = false;
    item.error = null;
    item.processed = false;
    console.log(`🔄 Reintentando preview ${index + 1}: ${item.url}`);
    processPreview(index);
  }

  // ============================================================
  //  CAPÍTULOS DESDE EL EDITOR
  // ============================================================
  function setCurrentChapters(chapters) {
    if (!chapters || chapters.length === 0) {
      currentItem.chapters = [];
      setSplitMode(false);
      return;
    }
    currentItem.chapters = chapters.map(chapter => ({
      ...chapter,
      isSelected: chapter.isSelected !== undefined ? chapter.isSelected : true,
      collaborator: chapter.collaborator || '',
      trackNumber: chapter.trackNumber || '',
    }));
    setSplitMode(true);
    console.log(`📥 Capítulos actualizados desde el editor: ${currentItem.chapters.length}`);
  }

  function setSplitMode(split) {
    currentItem.splitChapters = Boolean(split);
    const selector = `input[name="split-mode"][value="${split ? 'split' : 'single'}"]`;
    const input = elements.modalContent ? elements.modalContent.querySelector(selector) : null;
    if (input) input.checked = true;
    updateFooterInfo();
  }

  // ============================================================
  //  VALIDAR CAPÍTULOS MANUALES
  // ============================================================
  function validateManualChapters(text) {
    const lines = String(text || '').split('\n').map(line => line.trim()).filter(Boolean);

    if (lines.length === 0) {
      return { valid: false, error: 'No hay capítulos manuales. Escribe al menos una línea.' };
    }

    // Acepta " - ", "-", "–", "—" como separadores opcionales
    const regex = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*[-–—]?\s*(.+)$/;
    const errors = [];
    const parsed = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const match = line.match(regex);

      if (!match) {
        errors.push(`Línea ${i + 1}: "${line}" no tiene el formato correcto. Usa "MM:SS Título" o "HH:MM:SS Título".`);
        continue;
      }

      let start = 0;
      let isHoursFormat = false;

      if (match[3] !== undefined) {
        isHoursFormat = true;
        const hours = parseInt(match[1], 10);
        const minutes = parseInt(match[2], 10);
        const seconds = parseInt(match[3], 10);
        if (minutes >= 60 || seconds >= 60) {
          errors.push(`Línea ${i + 1}: en formato HH:MM:SS, minutos y segundos deben ser menores a 60.`);
          continue;
        }
        start = hours * 3600 + minutes * 60 + seconds;
      } else {
        const minutes = parseInt(match[1], 10);
        const seconds = parseInt(match[2], 10);
        if (seconds >= 60) {
          errors.push(`Línea ${i + 1}: los segundos deben ser menores a 60.`);
          continue;
        }
        start = minutes * 60 + seconds;
      }

      const title = match[4].trim();
      if (!title) {
        errors.push(`Línea ${i + 1}: falta el título del capítulo.`);
        continue;
      }

      parsed.push({ start, title, line: i + 1, isHoursFormat });
    }

    if (errors.length > 0) {
      return {
        valid: false,
        error: `Se encontraron ${errors.length} error(es) en los capítulos manuales.`,
        details: errors.join('\n'),
      };
    }

    if (parsed.length === 0) {
      return { valid: false, error: 'No se pudo interpretar ningún capítulo. Revisa el formato.', details: '' };
    }

    for (let i = 1; i < parsed.length; i++) {
      if (parsed[i].start <= parsed[i - 1].start) {
        return {
          valid: false,
          error: 'Los capítulos no están en orden ascendente.',
          details: `Línea ${parsed[i].line}: el tiempo (${OMC.utils.formatTime(parsed[i].start)}) debe ser mayor que el capítulo anterior (${OMC.utils.formatTime(parsed[i - 1].start)}).`,
        };
      }
    }

    console.log(`✅ Validación exitosa: ${parsed.length} capítulos válidos`);
    return { valid: true, chapters: parsed };
  }

  // ============================================================
  //  AÑADIR DESDE MODAL (playlists como bloque)
  // ============================================================
  async function addFromModal() {
    const selectedItems = previewItems.filter(item =>
      item.selected !== false && !item.error && item.data && item.processed
    );

    if (selectedItems.length === 0) {
      window.showChapterWarning(
        'Sin elementos válidos',
        'Procesa y selecciona al menos un enlace antes de añadirlo a la cola.'
      );
      focusPreviewList();
      return;
    }

    const manualTextarea = document.getElementById('manual-chapters');
    const manualText = (manualTextarea ? manualTextarea.value : manualChaptersText) || '';
    manualChaptersText = manualText;
    const wantsSplit = Boolean(currentItem.splitChapters);

    // ===== VALIDACIÓN DE CAPÍTULOS MANUALES =====
    if (wantsSplit && manualText.trim()) {
      const validation = validateManualChapters(manualText);
      if (!validation.valid) {
        window.showChapterError(
          'Error en capítulos manuales',
          validation.error,
          validation.details || ''
        );
        highlightManualChapters();
        return;
      }
    }

    if (wantsSplit && !manualText.trim()) {
      const hasAutoChapters = selectedItems.some(item =>
        item.data && Array.isArray(item.data.chapters) && item.data.chapters.length > 0
      );
      if (!hasAutoChapters) {
        window.showChapterError(
          'Faltan capítulos',
          'Elegiste "Separar en pistas" pero no hay capítulos manuales ni automáticos disponibles.',
          'Escribe capítulos en el campo inferior o cambia el formato de salida a "Pista única".'
        );
        highlightManualChapters();
        return;
      }
    }

    if (typeof window.showLoading === 'function') {
      window.showLoading(true, 'Añadiendo elementos...', 0);
    }

    let addedCount = 0;
    const total = selectedItems.length;
    let processed = 0;

    for (const item of selectedItems) {
      processed++;
      try {
        if (typeof window.updateLoadingProgress === 'function') {
          window.updateLoadingProgress((processed / total) * 100, `Añadiendo ${(item.data && item.data.title) || item.url}`);
        }

        const data = item.data;
        if (!data) continue;

        let chapters = [];
        let split = false;

        if (data.isPlaylist) {
          console.log('📋 Playlist detectada: se añade como un solo bloque');
        } else if (manualText.trim()) {
          const totalDuration = data.duration ? OMC.utils.parseTime(data.duration) : 0;
          const manualChapters = parseManualChapters(manualText, totalDuration);

          if (manualChapters.length === 0) {
            window.showChapterError(
              'Error al interpretar capítulos',
              'No se pudieron interpretar los capítulos manuales.',
              'Verifica el formato: MM:SS Título o HH:MM:SS Título'
            );
            if (typeof window.showLoading === 'function') window.showLoading(false);
            return;
          }

          chapters = manualChapters.map(chapter => ({
            ...chapter,
            isSelected: true,
            collaborator: '',
            trackNumber: '',
          }));
          split = true;
          console.log(`✂️ ${chapters.length} capítulos desde texto manual`);
        } else if (wantsSplit && Array.isArray(data.chapters) && data.chapters.length > 0) {
          chapters = data.chapters.map(chapter => ({
            ...chapter,
            isSelected: true,
            collaborator: '',
            trackNumber: '',
          }));
          split = true;
          console.log(`✂️ ${chapters.length} capítulos automáticos del vídeo`);
        }

        const queueItem = {
          url: item.url,
          title: data.title || 'Título no disponible',
          artist: data.artist || 'Artista desconocido',
          album: data.title || '',
          albumArtist: data.artist || '',
          collaborators: data.artist || '',
          genre: '',
          year: '',
          trackNumber: '',
          thumbnailUrl: data.thumbnailUrl || OMC.utils.DEFAULT_THUMBNAIL,
          duration: data.duration || '--:--',
          chapters: split ? chapters : [],
          splitChapters: split,
          customCoverPath: currentItem.customCoverPath || '',
          status: 'En cola',
          isPlaylist: Boolean(data.isPlaylist),
          entries: data.entries || [],
        };

        console.log(`📦 Añadiendo a cola: "${queueItem.title}" con ${chapters.length} capítulo(s)`);
        if (QueueManager.addItem(queueItem)) addedCount++;
      } catch (err) {
        console.error(`❌ Error añadiendo ${item.url}:`, err);
        if (typeof Swal !== 'undefined') {
          Swal.fire({
            icon: 'error',
            title: 'No se pudo añadir el elemento',
            text: err.message || 'Error desconocido',
            background: 'var(--color-background)',
            color: 'var(--color-text)',
            confirmButtonColor: 'var(--color-accent)',
          });
        }
      }
    }

    if (typeof window.showLoading === 'function') window.showLoading(false);

    if (addedCount > 0) {
      closeModals();
      Toast.show(`✅ ${addedCount} elemento(s) añadido(s) a la cola.`, 'success');
      previewItems = [];
      manualChaptersText = '';
      currentItem = createEmptyItem();
      console.log('🧹 Modal reiniciado después de añadir');
    } else {
      window.showChapterWarning('Sin cambios', 'No se pudo añadir ningún elemento a la cola.');
    }
  }

  function focusPreviewList() {
    const list = document.getElementById('preview-list');
    if (list) list.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function highlightManualChapters() {
    const textarea = document.getElementById('manual-chapters');
    if (!textarea) return;
    const details = textarea.closest('details');
    if (details) details.open = true;
    textarea.focus();
    textarea.style.borderColor = 'var(--color-error)';
    setTimeout(() => { textarea.style.borderColor = ''; }, 4000);
  }

  // ============================================================
  //  PARSEAR CAPÍTULOS MANUALES
  // ============================================================
  function parseManualChapters(text, totalDuration) {
    const lines = String(text || '').split('\n').map(line => line.trim()).filter(Boolean);
    const chapters = [];
    const regex = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*[-–—]?\s*(.+)$/;

    for (const line of lines) {
      const match = line.match(regex);
      if (!match) {
        console.warn(`   ⚠️ Línea ignorada (no coincide con el formato): "${line}"`);
        continue;
      }

      let start = 0;
      const title = match[4].trim();

      if (match[3] !== undefined) {
        start = parseInt(match[1], 10) * 3600 + parseInt(match[2], 10) * 60 + parseInt(match[3], 10);
      } else {
        start = parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
      }

      if (start < 0) continue;
      if (totalDuration > 0 && start >= totalDuration) {
        console.warn(`   ⚠️ Capítulo "${title}" descartado: empieza después del final del audio`);
        continue;
      }

      chapters.push({ title, start, end: 0, isSelected: true, videoUrl: '' });
    }

    if (chapters.length === 0) return chapters;

    chapters.sort((a, b) => a.start - b.start);
    for (let i = 0; i < chapters.length; i++) {
      chapters[i].end = (i + 1 < chapters.length) ? chapters[i + 1].start : (totalDuration || 0);
    }

    console.log(`   ✅ Total capítulos parseados: ${chapters.length}`);
    return chapters;
  }

  // ============================================================
  //  PORTADA DEL MODAL DE AGREGAR
  // ============================================================
  async function pickAddCover() {
    try {
      const coverPath = await api.dialog.selectFile();
      if (!coverPath) return;
      currentItem.customCoverPath = coverPath;
      const label = document.getElementById('add-cover-label');
      if (label) label.textContent = basename(coverPath);
      Toast.show('Portada personalizada lista para aplicarse.', 'success');
      console.log('🖼️ Portada personalizada seleccionada');
    } catch (err) {
      Toast.error('No se pudo elegir la portada', err.message);
    }
  }

  // ============================================================
  //  EDITOR DE CAPÍTULOS (dividir manualmente)
  // ============================================================
  function openManualEditor() {
    const urlField = document.getElementById('add-url');
    const firstUrl = String((urlField && urlField.value) || currentItem.url || '')
      .split('\n').map(line => line.trim()).filter(Boolean)[0];

    if (!firstUrl) {
      Toast.warning('Falta un enlace', 'Añade primero la dirección del vídeo que quieres dividir.');
      return;
    }
    if (!/youtube\.com|youtu\.be/i.test(firstUrl)) {
      Toast.warning('Enlace no válido', 'El editor de capítulos sólo funciona con vídeos de YouTube.');
      return;
    }
    EditorManager.openEditor(firstUrl);
  }

  // ============================================================
  //  MODAL DE EDICIÓN
  // ============================================================
  function openEdit(item) {
    if (!item) return;
    if (item.isCompleted || item.isDownloading) {
      Toast.error('No se puede editar', 'No se puede editar durante la descarga o si ya está completado.');
      return;
    }
    itemToEdit = item;
    showModal('edit');
    console.log('✏️ Modal de edición abierto para:', item.title);
  }

  function fieldMarkup(id, label, value, placeholder) {
    return `
      <label class="form-field">
        <span class="field-label">${escapeMarkup(label)}</span>
        <input type="text" id="${id}" placeholder="${escapeMarkup(placeholder || label)}" value="${escapeMarkup(value || '')}">
      </label>
    `;
  }

  function renderEditModal() {
    if (!itemToEdit) return;
    const item = itemToEdit;
    const isPlaylist = Boolean(item.isPlaylist);
    const chapters = Array.isArray(item.chapters) ? item.chapters : [];
    const hasChapters = !isPlaylist && chapters.length > 0;
    const entries = isPlaylist ? (item.entries || []) : [];

    const subtitle = isPlaylist
      ? 'Los datos globales se aplican a toda la playlist; abajo puedes revisar cada pista.'
      : hasChapters
        ? 'Los datos globales se aplicarán a todas las pistas del bloque.'
        : 'Revisa y corrige los metadatos antes de descargar.';

    let html = `
      <div class="modal-header">
        <div class="modal-title-group">
          <span class="modal-eyebrow"><i class="fas fa-pen"></i> Editar metadatos</span>
          <h2 id="modal-title">${escapeMarkup(item.title || 'Elemento de la cola')}</h2>
          <p>${escapeMarkup(subtitle)}</p>
        </div>
        <button id="modal-close-x" class="modal-close" type="button" title="Cerrar" aria-label="Cerrar">
          <i class="fas fa-times"></i>
        </button>
      </div>

      <div class="modal-body">
        <section class="modal-section">
          <div class="modal-section-head">
            <h3><span class="step-badge">1</span> Datos del audio</h3>
          </div>
          <div class="form-grid">
            ${(!hasChapters && !isPlaylist) ? fieldMarkup('edit-title', 'Título', item.title, 'Título de la pista') : ''}
            ${fieldMarkup('edit-artist', 'Intérpretes', item.artist, 'Artista o artistas')}
            ${fieldMarkup('edit-album', 'Álbum', item.album, 'Álbum')}
            ${fieldMarkup('edit-albumartist', 'Intérprete del álbum', item.albumArtist, 'Intérprete del álbum')}
            ${fieldMarkup('edit-genre', 'Género', item.genre, 'Género')}
            ${fieldMarkup('edit-year', 'Año', item.year, 'Año')}
            ${fieldMarkup('edit-collaborator', 'Colaborador', item.collaborators || item.artist, 'Colaborador (se aplica a todo el bloque)')}
            ${(!hasChapters && !isPlaylist) ? fieldMarkup('edit-track', 'Número de pista', item.trackNumber, 'Nº de pista') : ''}
          </div>
        </section>

        <section class="modal-section">
          <div class="modal-section-head">
            <h3><span class="step-badge">2</span> Portada</h3>
          </div>
          <div class="cover-row">
            <span class="cover-label"><i class="fas fa-image"></i> Imagen</span>
            <button id="btn-cover" class="btn btn-secondary" type="button"><i class="fas fa-upload"></i> Seleccionar</button>
            <span id="cover-filename" class="cover-filename">${escapeMarkup(item.customCoverPath ? basename(item.customCoverPath) : 'Ninguna')}</span>
          </div>
        </section>
    `;

    if (hasChapters) {
      html += `
        <section class="modal-section">
          <div class="modal-section-head">
            <h3><span class="step-badge">3</span> Pistas del bloque</h3>
            <span class="modal-hint">${chapters.length} pista(s)</span>
          </div>
          <div class="data-table">
            <div class="data-table-head chapters-grid">
              <span>Título</span>
              <span style="text-align:center;">Inicio</span>
              <span style="text-align:center;">Fin</span>
              <span style="text-align:center;">#</span>
              <span></span>
            </div>
            <div id="edit-chapters-list">
              ${chapters.map((chapter, idx) => `
                <div class="chapter-row" data-idx="${idx}">
                  <input type="text" placeholder="Título" value="${escapeMarkup(chapter.title || '')}">
                  <input type="text" placeholder="Inicio" value="${OMC.utils.formatTime(chapter.start)}" style="text-align:center;">
                  <input type="text" placeholder="Fin" value="${OMC.utils.formatTime(chapter.end)}" style="text-align:center;">
                  <input type="text" placeholder="#" value="${idx + 1}" readonly>
                  <button class="delete-chapter" type="button" title="Quitar pista" aria-label="Quitar pista">
                    <i class="fas fa-trash-alt"></i>
                  </button>
                </div>
              `).join('')}
            </div>
          </div>
        </section>
      `;
    }

    if (isPlaylist && entries.length > 0) {
      html += `
        <section class="modal-section">
          <div class="modal-section-head">
            <h3><span class="step-badge">3</span> Pistas de la playlist</h3>
            <span class="modal-hint">${entries.length} pista(s)</span>
          </div>
          <div class="data-table">
            <div class="data-table-head playlist-grid">
              <span style="text-align:center;">Nº</span>
              <span>Título</span>
            </div>
            <div id="edit-playlist-entries">
              ${entries.map((entry, idx) => `
                <div class="playlist-entry-row" data-idx="${idx}">
                  <span class="playlist-entry-index">${idx + 1}</span>
                  <input type="text" placeholder="Título de la pista" value="${escapeMarkup(entry.title || '')}">
                </div>
              `).join('')}
            </div>
          </div>
        </section>
      `;
    }

    html += `
      </div>

      <div class="modal-footer">
        <span class="modal-footer-info" id="modal-footer-info">Los cambios se aplican al guardar</span>
        <div class="modal-toolbar-actions">
          <button id="modal-cancel" class="btn btn-secondary" type="button">Cancelar</button>
          <button id="modal-save" class="btn btn-success" type="button"><i class="fas fa-save"></i> Guardar cambios</button>
        </div>
      </div>
    `;

    elements.modalContent.innerHTML = html;
    if (hasChapters) renumberChapterRows();
  }

  function renumberChapterRows() {
    const rows = elements.modalContent.querySelectorAll('#edit-chapters-list .chapter-row');
    rows.forEach((row, idx) => {
      const trackInput = row.querySelector('input[placeholder="#"]');
      if (trackInput) trackInput.value = idx + 1;
    });
  }

  // ============================================================
  //  GUARDAR EDICIÓN
  // ============================================================
  function saveEdit() {
    if (!itemToEdit) return;
    const item = itemToEdit;
    const isPlaylist = Boolean(item.isPlaylist);
    const hasChapters = !isPlaylist && Array.isArray(item.chapters) && item.chapters.length > 0;
    const value = (id) => (document.getElementById(id)?.value || '').trim();

    const updatedItem = {
      artist: value('edit-artist') || item.artist,
      album: value('edit-album') || item.album,
      albumArtist: value('edit-albumartist') || item.albumArtist,
      genre: value('edit-genre') || item.genre,
      year: value('edit-year') || item.year,
      collaborators: value('edit-collaborator') || item.collaborators,
    };

    const coverPath = document.getElementById('edit-cover-path')?.value;
    if (coverPath) updatedItem.customCoverPath = coverPath;

    if (hasChapters) {
      const newChapters = [];
      elements.modalContent.querySelectorAll('#edit-chapters-list .chapter-row').forEach((row, idx) => {
        const titleInput = row.querySelector('input[placeholder="Título"]');
        if (!titleInput || !titleInput.value.trim()) return;
        newChapters.push({
          title: titleInput.value.trim(),
          collaborator: '',
          trackNumber: String(idx + 1),
          start: OMC.utils.parseTime(row.querySelector('input[placeholder="Inicio"]')?.value || '0'),
          end: OMC.utils.parseTime(row.querySelector('input[placeholder="Fin"]')?.value || '0'),
          isSelected: true,
          videoUrl: item.chapters[idx]?.videoUrl || '',
        });
      });
      updatedItem.chapters = newChapters;
      updatedItem.splitChapters = newChapters.length > 0;
    }

    if (isPlaylist) {
      const newEntries = [];
      elements.modalContent.querySelectorAll('#edit-playlist-entries .playlist-entry-row').forEach((row, idx) => {
        const titleInput = row.querySelector('input[placeholder="Título de la pista"]');
        if (!titleInput || !titleInput.value.trim()) return;
        newEntries.push({ ...(item.entries[idx] || {}), title: titleInput.value.trim() });
      });
      updatedItem.entries = newEntries;
    }

    if (!hasChapters && !isPlaylist) {
      updatedItem.title = value('edit-title') || item.title;
      updatedItem.trackNumber = value('edit-track') || item.trackNumber;
      updatedItem.chapters = [];
      updatedItem.splitChapters = false;
    }

    QueueManager.updateItem(item.id, updatedItem);
    closeModals();
    Toast.show('✅ Metadatos actualizados correctamente.', 'success');
    console.log('💾 Metadatos guardados para:', item.title);
  }

  // ============================================================
  //  SELECCIONAR PORTADA (modal de edición)
  // ============================================================
  async function selectCoverFile() {
    try {
      const result = await api.dialog.selectFile();
      if (!result) return;

      const filename = basename(result);
      const label = document.getElementById('cover-filename');
      if (label) label.textContent = filename;

      let hidden = document.getElementById('edit-cover-path');
      if (!hidden) {
        hidden = document.createElement('input');
        hidden.id = 'edit-cover-path';
        hidden.type = 'hidden';
        elements.modalContent.appendChild(hidden);
      }
      hidden.value = result;
      Toast.show('Portada seleccionada.', 'success');
      console.log('🖼️ Portada seleccionada:', filename);
    } catch (err) {
      Toast.error('No se pudo seleccionar la portada', err.message);
    }
  }

  // ============================================================
  //  CERRAR
  // ============================================================
  function closeModals() {
    if (!elements.modalOverlay) return;
    elements.modalOverlay.classList.remove('active');
    elements.modalOverlay.setAttribute('aria-hidden', 'true');
    if (elements.modalContent) elements.modalContent.innerHTML = '';
    // El modal de capítulos usa la clase .active del CSS (z-index propio)
    const chapterOverlay = document.getElementById('chapter-modal-overlay');
    if (chapterOverlay) chapterOverlay.classList.remove('active');
    itemToEdit = null;
    clearTimeout(urlDebounce);
    console.log('🔒 Modal cerrado');
  }

  // ============================================================
  //  EXPOSICIÓN PÚBLICA
  // ============================================================
  return {
    init,
    openAdd,
    openEdit,
    closeModals,
    setCurrentChapters,
    retryPreview,
    processPreview,
    fetchPreviews,
    validateManualChapters,
    parseManualChapters,
  };
})();

window.OMC = window.OMC || {};
window.OMC.modal = ModalManager;

console.log('📦 ModalManager cargado correctamente');
