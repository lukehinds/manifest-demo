/**
 * UI controller: state, event wiring and rendering.
 * All dynamic content is rendered with createElement/textContent (see ui.js#h).
 */
import { ApiError, createApiClient, resolveBaseUrl } from './api.js';
import {
  completionPercent,
  debounce,
  hasActiveFilters,
  h,
  normalizeFilters,
  pluralize,
  renderTodoItem,
  toDateInputValue,
  validateTodoInput,
} from './ui.js';

const THEME_KEY = 'focustask.theme';
const TOAST_MS = 3000;
const MAX_TOASTS = 3;

/* ----------------------------- Theme ----------------------------------- */

function readStoredTheme() {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch {
    return null;
  }
}

function storeTheme(theme) {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* storage unavailable: theme still applies for this page view */
  }
}

function preferredTheme() {
  const stored = readStoredTheme();
  if (stored) return stored;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme, button) {
  document.documentElement.setAttribute('data-theme', theme);
  if (button) {
    const dark = theme === 'dark';
    button.setAttribute('aria-pressed', String(dark));
    button.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  }
}

// Apply as early as possible to minimise a flash of the wrong theme.
applyTheme(preferredTheme(), null);

/* ----------------------------- App ------------------------------------- */

function init() {
  const $ = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing element #${id}`);
    return el;
  };

  const dom = {
    themeBtn: $('themeToggleBtn'),
    dateDisplay: $('currentDateDisplay'),
    errorBanner: $('errorBanner'),
    errorBannerText: $('errorBannerText'),
    retryBtn: $('retryBtn'),
    statsPercent: $('statsPercent'),
    progressBar: $('progressBar'),
    progressFill: $('progressBarFill'),
    statTotal: $('statTotal'),
    statActive: $('statActive'),
    statCompleted: $('statCompleted'),
    statOverdue: $('statOverdue'),
    addForm: $('addTodoForm'),
    addBtn: $('addBtn'),
    titleInput: $('todoInput'),
    descInput: $('descriptionInput'),
    priorityInput: $('prioritySelect'),
    categoryInput: $('categorySelect'),
    dueInput: $('dueDateInput'),
    searchInput: $('searchInput'),
    clearSearchBtn: $('clearSearchBtn'),
    tabs: Array.from(document.querySelectorAll('.filter-tabs [role="tab"]')),
    countAll: $('countAll'),
    countActive: $('countActive'),
    countCompleted: $('countCompleted'),
    filterPriority: $('filterPriority'),
    filterCategory: $('filterCategory'),
    sortBy: $('sortBy'),
    bulkText: $('bulkSummaryText'),
    toggleAllBtn: $('toggleAllBtn'),
    clearCompletedBtn: $('clearCompletedBtn'),
    loading: $('loadingState'),
    list: $('todoList'),
    empty: $('emptyState'),
    emptyTitle: $('emptyStateTitle'),
    emptyDesc: $('emptyStateDesc'),
    resetFiltersBtn: $('resetFiltersBtn'),
    modal: $('editModal'),
    editForm: $('editTodoForm'),
    editTitle: $('editTitle'),
    editDesc: $('editDescription'),
    editPriority: $('editPriority'),
    editCategory: $('editCategory'),
    editDue: $('editDueDate'),
    clearDueBtn: $('clearDueDateBtn'),
    editFormError: $('editFormError'),
    saveEditBtn: $('saveEditBtn'),
    closeModalBtn: $('closeModalBtn'),
    cancelEditBtn: $('cancelEditBtn'),
    toasts: $('toastContainer'),
  };

  const api = createApiClient({ baseUrl: resolveBaseUrl(document) });

  const state = {
    filters: normalizeFilters({}),
    items: [],
    stats: { total: 0, active: 0, completed: 0, overdue: 0 },
    loading: false,
    loaded: false,
    error: null,
    busyIds: new Set(),
    bulkBusy: false,
    editing: null, // todo being edited
    lastFocus: null,
  };

  let listRequestSeq = 0;
  let listAbort = null;

  /* --------------------------- Helpers --------------------------------- */

  function toast(message, kind = 'info') {
    const node = h(document, 'div', { className: `toast toast-${kind}`, text: message });
    dom.toasts.appendChild(node);
    while (dom.toasts.childElementCount > MAX_TOASTS) dom.toasts.firstElementChild.remove();
    setTimeout(() => node.remove(), TOAST_MS);
  }

  function describeError(err) {
    if (err instanceof ApiError) {
      if (err.isUnauthorized) return 'You are not authorized to access tasks. Please sign in and try again.';
      return err.message;
    }
    return 'Something went wrong. Please try again.';
  }

  function setFieldError(input, errorEl, message) {
    if (message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
      input.setAttribute('aria-invalid', 'true');
    } else {
      errorEl.textContent = '';
      errorEl.hidden = true;
      input.removeAttribute('aria-invalid');
    }
  }

  function fieldErrorEl(input) {
    const id = input.getAttribute('aria-describedby');
    return id ? document.getElementById(id) : null;
  }

  function showFormErrors(fields, errors) {
    let first = null;
    for (const [key, input] of Object.entries(fields)) {
      const errEl = fieldErrorEl(input);
      if (!errEl) continue;
      setFieldError(input, errEl, errors[key]);
      if (errors[key] && !first) first = input;
    }
    if (first) first.focus();
    return !first;
  }

  /* --------------------------- Data ------------------------------------ */

  async function loadTodos({ quiet = false } = {}) {
    const seq = ++listRequestSeq;
    if (listAbort) listAbort.abort();
    listAbort = new AbortController();

    state.loading = true;
    if (!quiet) renderLoading();
    try {
      const { items, stats } = await api.listTodos(state.filters, { signal: listAbort.signal });
      if (seq !== listRequestSeq) return; // a newer request superseded this one
      state.items = items;
      state.stats = stats;
      state.error = null;
      state.loaded = true;
    } catch (err) {
      if (seq !== listRequestSeq) return;
      if (err instanceof ApiError && err.code === 'aborted') return;
      state.error = err;
    } finally {
      if (seq === listRequestSeq) {
        state.loading = false;
        render();
      }
    }
  }

  async function runMutation(id, fn, successMessage) {
    if (id !== null) state.busyIds.add(String(id));
    else state.bulkBusy = true;
    render();
    try {
      const result = await fn();
      if (successMessage) toast(typeof successMessage === 'function' ? successMessage(result) : successMessage, 'success');
      return result;
    } catch (err) {
      if (err instanceof ApiError && err.isNotFound && id !== null) {
        toast('That task no longer exists. The list has been refreshed.', 'danger');
      } else {
        toast(describeError(err), 'danger');
      }
      throw err;
    } finally {
      if (id !== null) state.busyIds.delete(String(id));
      else state.bulkBusy = false;
      await loadTodos({ quiet: true });
    }
  }

  /* --------------------------- Render ---------------------------------- */

  function renderLoading() {
    dom.loading.hidden = !(state.loading && !state.loaded);
    dom.list.setAttribute('aria-busy', state.loading ? 'true' : 'false');
  }

  function renderStats() {
    const { total, active, completed, overdue } = state.stats;
    const pct = completionPercent(state.stats);
    dom.statTotal.textContent = String(total);
    dom.statActive.textContent = String(active);
    dom.statCompleted.textContent = String(completed);
    dom.statOverdue.textContent = String(overdue);
    dom.statsPercent.textContent = `${pct}%`;
    dom.progressFill.style.width = `${pct}%`; // CSSOM, allowed under style-src 'self'
    dom.progressBar.setAttribute('aria-valuenow', String(pct));
    dom.progressBar.setAttribute('aria-valuetext', `${completed} of ${total} tasks completed (${pct}%)`);
    dom.countAll.textContent = String(total);
    dom.countActive.textContent = String(active);
    dom.countCompleted.textContent = String(completed);
  }

  function renderBanner() {
    if (state.error) {
      dom.errorBannerText.textContent = describeError(state.error);
      dom.errorBanner.hidden = false;
    } else {
      dom.errorBanner.hidden = true;
      dom.errorBannerText.textContent = '';
    }
  }

  function renderBulk() {
    const { total, active, completed } = state.stats;
    const allDone = total > 0 && active === 0;
    dom.toggleAllBtn.textContent = allDone ? 'Mark all active' : 'Complete all';
    dom.toggleAllBtn.disabled = state.bulkBusy || total === 0;
    dom.clearCompletedBtn.disabled = state.bulkBusy || completed === 0;
    dom.bulkText.textContent = state.loaded
      ? `${pluralize(state.items.length, 'task')} shown · ${active} active`
      : '';
  }

  function renderTabs() {
    for (const tab of dom.tabs) {
      const selected = tab.dataset.status === state.filters.status;
      tab.classList.toggle('active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    dom.clearSearchBtn.hidden = dom.searchInput.value === '';
  }

  function renderList() {
    // Preserve focus across re-render when it was on a control inside the list.
    const active = document.activeElement;
    const focusKey = active && dom.list.contains(active)
      ? { id: active.getAttribute('data-id'), action: active.getAttribute('data-action') }
      : null;

    const now = new Date();
    const frag = document.createDocumentFragment();
    for (const todo of state.items) {
      frag.appendChild(renderTodoItem(document, todo, { now, busy: state.busyIds.has(String(todo.id)) }));
    }
    dom.list.replaceChildren(frag);

    if (focusKey && focusKey.id && focusKey.action) {
      const target = Array.from(dom.list.querySelectorAll('[data-action]')).find(
        (n) => n.getAttribute('data-id') === focusKey.id && n.getAttribute('data-action') === focusKey.action,
      );
      if (target && !target.disabled) target.focus();
      else if (target || !dom.list.contains(document.activeElement)) dom.list.focus();
    }

    const showEmpty = state.loaded && !state.error && state.items.length === 0;
    dom.empty.hidden = !showEmpty;
    if (showEmpty) {
      const filtered = hasActiveFilters(state.filters);
      dom.emptyTitle.textContent = filtered ? 'No matching tasks' : 'No tasks yet';
      dom.emptyDesc.textContent = filtered
        ? 'Try a different search or reset the filters.'
        : 'Add a new task above to get started.';
      dom.resetFiltersBtn.hidden = !filtered;
    }
  }

  function render() {
    renderLoading();
    renderBanner();
    renderStats();
    renderTabs();
    renderBulk();
    renderList();
  }

  /* --------------------------- Filters --------------------------------- */

  function setFilters(patch) {
    state.filters = normalizeFilters({ ...state.filters, ...patch });
    renderTabs();
    loadTodos();
  }

  const debouncedSearch = debounce((value) => setFilters({ search: value }), 300);

  dom.searchInput.addEventListener('input', () => {
    dom.clearSearchBtn.hidden = dom.searchInput.value === '';
    debouncedSearch(dom.searchInput.value);
  });

  dom.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dom.searchInput.value) {
      e.preventDefault();
      clearSearch();
    }
  });

  function clearSearch() {
    debouncedSearch.cancel();
    dom.searchInput.value = '';
    setFilters({ search: '' });
    dom.searchInput.focus();
  }

  dom.clearSearchBtn.addEventListener('click', clearSearch);

  dom.tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => setFilters({ status: tab.dataset.status }));
    tab.addEventListener('keydown', (e) => {
      let next = null;
      if (e.key === 'ArrowRight') next = dom.tabs[(index + 1) % dom.tabs.length];
      else if (e.key === 'ArrowLeft') next = dom.tabs[(index - 1 + dom.tabs.length) % dom.tabs.length];
      else if (e.key === 'Home') next = dom.tabs[0];
      else if (e.key === 'End') next = dom.tabs[dom.tabs.length - 1];
      if (next) {
        e.preventDefault();
        next.focus();
        setFilters({ status: next.dataset.status });
      }
    });
  });

  dom.filterPriority.addEventListener('change', () => setFilters({ priority: dom.filterPriority.value }));
  dom.filterCategory.addEventListener('change', () => setFilters({ category: dom.filterCategory.value }));
  dom.sortBy.addEventListener('change', () => setFilters({ sort: dom.sortBy.value }));

  dom.resetFiltersBtn.addEventListener('click', () => {
    debouncedSearch.cancel();
    dom.searchInput.value = '';
    dom.filterPriority.value = 'all';
    dom.filterCategory.value = 'all';
    setFilters({ status: 'all', priority: 'all', category: 'all', search: '' });
    dom.titleInput.focus();
  });

  dom.retryBtn.addEventListener('click', () => loadTodos());

  /* --------------------------- Create ---------------------------------- */

  const addFields = {
    title: dom.titleInput,
    description: dom.descInput,
    due_date: dom.dueInput,
  };

  for (const input of Object.values(addFields)) {
    input.addEventListener('input', () => {
      const errEl = fieldErrorEl(input);
      if (errEl && !errEl.hidden) setFieldError(input, errEl, null);
    });
  }

  let creating = false;
  dom.addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (creating) return;
    const { ok, value, errors } = validateTodoInput({
      title: dom.titleInput.value,
      description: dom.descInput.value,
      priority: dom.priorityInput.value,
      category: dom.categoryInput.value,
      due_date: dom.dueInput.value,
    });
    if (!showFormErrors(addFields, errors) || !ok) return;

    creating = true;
    dom.addBtn.disabled = true;
    try {
      await runMutation(null, () => api.createTodo(value), 'Task added');
      dom.titleInput.value = '';
      dom.descInput.value = '';
      dom.dueInput.value = '';
      dom.titleInput.focus();
    } catch {
      /* toast already shown; keep the user's input */
    } finally {
      creating = false;
      dom.addBtn.disabled = false;
    }
  });

  /* --------------------------- List actions ---------------------------- */

  function findTodo(id) {
    return state.items.find((t) => String(t.id) === id) || null;
  }

  dom.list.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLInputElement) || target.dataset.action !== 'toggle') return;
    const id = target.dataset.id;
    const completed = target.checked;
    runMutation(id, () => api.updateTodo(id, { completed }), completed ? 'Task completed' : 'Task marked active')
      .catch(() => {});
  });

  dom.list.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button[data-action]') : null;
    if (!btn || btn.disabled) return;
    const id = btn.dataset.id;
    const todo = findTodo(id);
    if (!todo) return;
    if (btn.dataset.action === 'edit') openEditor(todo, btn);
    else if (btn.dataset.action === 'delete') {
      runMutation(id, () => api.deleteTodo(id), 'Task deleted')
        .then(() => {
          if (!dom.list.contains(document.activeElement)) dom.list.focus();
        })
        .catch(() => {});
    }
  });

  dom.list.addEventListener('dblclick', (e) => {
    const text = e.target instanceof Element ? e.target.closest('.todo-text') : null;
    const li = text ? text.closest('li[data-id]') : null;
    const todo = li ? findTodo(li.dataset.id) : null;
    if (todo && !state.busyIds.has(String(todo.id))) openEditor(todo, li.querySelector('[data-action="edit"]'));
  });

  /* --------------------------- Bulk ------------------------------------ */

  dom.toggleAllBtn.addEventListener('click', () => {
    const { total, active } = state.stats;
    const completed = !(total > 0 && active === 0);
    runMutation(null, () => api.bulkComplete(completed), (r) => {
      const n = r && Number.isFinite(Number(r.updated)) ? Number(r.updated) : 0;
      return completed ? `Marked ${pluralize(n, 'task')} complete` : `Marked ${pluralize(n, 'task')} active`;
    }).catch(() => {});
  });

  dom.clearCompletedBtn.addEventListener('click', () => {
    const n = state.stats.completed;
    if (n === 0) return;
    if (!window.confirm(`Delete ${pluralize(n, 'completed task')}? This cannot be undone.`)) return;
    runMutation(null, () => api.clearCompleted(), (r) => {
      const d = r && Number.isFinite(Number(r.deleted)) ? Number(r.deleted) : 0;
      return `Cleared ${pluralize(d, 'completed task')}`;
    }).catch(() => {});
  });

  /* --------------------------- Edit dialog ----------------------------- */

  const editFields = {
    title: dom.editTitle,
    description: dom.editDesc,
    due_date: dom.editDue,
  };

  function ensureOption(select, value) {
    if (!value) return;
    if (!Array.from(select.options).some((o) => o.value === value)) {
      // Unknown category from the server: add it so editing doesn't silently change it.
      select.appendChild(h(document, 'option', { text: value, attrs: { value } }));
    }
  }

  function openEditor(todo, trigger) {
    state.editing = todo;
    state.lastFocus = trigger || document.activeElement;
    dom.editTitle.value = typeof todo.title === 'string' ? todo.title : '';
    dom.editDesc.value = typeof todo.description === 'string' ? todo.description : '';
    dom.editPriority.value = ['low', 'medium', 'high'].includes(todo.priority) ? todo.priority : 'medium';
    const category = typeof todo.category === 'string' && todo.category ? todo.category : 'General';
    ensureOption(dom.editCategory, category);
    dom.editCategory.value = category;
    dom.editDue.value = toDateInputValue(todo.due_date);
    showFormErrors(editFields, {});
    dom.editFormError.hidden = true;
    dom.saveEditBtn.disabled = false;
    if (typeof dom.modal.showModal === 'function') dom.modal.showModal();
    else dom.modal.setAttribute('open', '');
    dom.editTitle.focus();
    dom.editTitle.select();
  }

  function closeEditor() {
    if (dom.modal.open) {
      if (typeof dom.modal.close === 'function') dom.modal.close();
      else dom.modal.removeAttribute('open');
    }
  }

  dom.modal.addEventListener('close', () => {
    state.editing = null;
    const back = state.lastFocus;
    state.lastFocus = null;
    if (back && document.contains(back) && !back.disabled) back.focus();
    else dom.list.focus();
  });

  // Escape fires "cancel" on a modal <dialog>; also handle browsers without native support.
  dom.modal.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeEditor();
    }
  });
  // Click on the backdrop (the dialog element itself, outside the form) closes it.
  dom.modal.addEventListener('click', (e) => {
    if (e.target === dom.modal) closeEditor();
  });
  dom.closeModalBtn.addEventListener('click', closeEditor);
  dom.cancelEditBtn.addEventListener('click', closeEditor);
  dom.clearDueBtn.addEventListener('click', () => {
    dom.editDue.value = '';
    setFieldError(dom.editDue, fieldErrorEl(dom.editDue), null);
    dom.editDue.focus();
  });

  dom.editForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const todo = state.editing;
    if (!todo) return;
    const { ok, value, errors } = validateTodoInput({
      title: dom.editTitle.value,
      description: dom.editDesc.value,
      priority: dom.editPriority.value,
      category: dom.editCategory.value,
      due_date: dom.editDue.value,
    });
    dom.editFormError.hidden = true;
    if (!showFormErrors(editFields, errors) || !ok) return;

    dom.saveEditBtn.disabled = true;
    try {
      // due_date is always sent so clearing it results in null on the server.
      await api.updateTodo(todo.id, value);
      toast('Task updated', 'success');
      closeEditor();
      loadTodos({ quiet: true });
    } catch (err) {
      dom.editFormError.textContent = describeError(err);
      dom.editFormError.hidden = false;
      if (err instanceof ApiError && err.isNotFound) {
        closeEditor();
        toast('That task no longer exists. The list has been refreshed.', 'danger');
        loadTodos({ quiet: true });
      }
    } finally {
      dom.saveEditBtn.disabled = false;
    }
  });

  /* --------------------------- Global ---------------------------------- */

  dom.themeBtn.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next, dom.themeBtn);
    storeTheme(next);
  });
  applyTheme(document.documentElement.getAttribute('data-theme') || preferredTheme(), dom.themeBtn);

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      dom.searchInput.focus();
      dom.searchInput.select();
    }
  });

  dom.dateDisplay.textContent = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  render();
  loadTodos();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
