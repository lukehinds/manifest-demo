/**
 * Pure helpers: constants, validation, formatting and a safe DOM builder.
 * The DOM builder only ever uses createElement / createElementNS / textContent / setAttribute.
 */

export const LIMITS = Object.freeze({
  titleMax: 200,
  descriptionMax: 2000,
  categoryMax: 50,
});

export const PRIORITIES = Object.freeze(['low', 'medium', 'high']);
export const PRIORITY_LABELS = Object.freeze({ low: 'Low', medium: 'Medium', high: 'High' });

export const CATEGORIES = Object.freeze(['General', 'Personal', 'Work', 'Shopping', 'Health', 'Other']);

export const STATUSES = Object.freeze(['all', 'active', 'completed']);

export const SORT_OPTIONS = Object.freeze([
  { value: 'created_desc', label: 'Newest first' },
  { value: 'created_asc', label: 'Oldest first' },
  { value: 'due_asc', label: 'Due soonest' },
  { value: 'priority_desc', label: 'Priority (high → low)' },
  { value: 'title_asc', label: 'Title (A–Z)' },
]);

const SORT_VALUES = new Set(SORT_OPTIONS.map((o) => o.value));
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/** Return 'YYYY-MM-DD' for an ISO date/datetime string, or '' if not parseable. */
export function toDateInputValue(value) {
  if (typeof value !== 'string') return '';
  const m = DATE_RE.exec(value);
  if (!m) return '';
  const [, y, mo, d] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d));
  if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(mo) - 1 || date.getDate() !== Number(d)) {
    return '';
  }
  return `${y}-${mo}-${d}`;
}

function parseLocalDate(value) {
  const v = toDateInputValue(value);
  if (!v) return null;
  const [y, m, d] = v.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Validate and normalise a todo form.
 * @param {object} input raw form values
 * @returns {{ ok: boolean, value: object, errors: Record<string,string> }}
 */
export function validateTodoInput(input = {}) {
  const errors = {};
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const category = typeof input.category === 'string' ? input.category.trim() : '';
  const priority = typeof input.priority === 'string' ? input.priority : '';
  const rawDue = typeof input.due_date === 'string' ? input.due_date.trim() : '';

  if (!title) errors.title = 'Title is required.';
  else if (title.length > LIMITS.titleMax) errors.title = `Title must be at most ${LIMITS.titleMax} characters.`;

  if (description.length > LIMITS.descriptionMax) {
    errors.description = `Description must be at most ${LIMITS.descriptionMax} characters.`;
  }

  if (!category) errors.category = 'Category is required.';
  else if (category.length > LIMITS.categoryMax) {
    errors.category = `Category must be at most ${LIMITS.categoryMax} characters.`;
  }

  if (!PRIORITIES.includes(priority)) errors.priority = 'Choose a valid priority.';

  let due_date = null;
  if (rawDue) {
    due_date = toDateInputValue(rawDue);
    if (!due_date || due_date.length !== rawDue.length) {
      errors.due_date = 'Enter a valid date (YYYY-MM-DD).';
      due_date = null;
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    value: { title, description, priority, category, due_date },
    errors,
  };
}

/** Normalise filter state so only known values reach the API. */
export function normalizeFilters(filters = {}) {
  const status = STATUSES.includes(filters.status) ? filters.status : 'all';
  const priority = PRIORITIES.includes(filters.priority) ? filters.priority : 'all';
  const category = CATEGORIES.includes(filters.category) ? filters.category : 'all';
  const sort = SORT_VALUES.has(filters.sort) ? filters.sort : 'created_desc';
  const search = typeof filters.search === 'string' ? filters.search.trim().slice(0, LIMITS.titleMax) : '';
  return { status, priority, category, sort, search };
}

export function hasActiveFilters(filters) {
  const f = normalizeFilters(filters);
  return f.status !== 'all' || f.priority !== 'all' || f.category !== 'all' || f.search !== '';
}

/**
 * Describe a due date relative to `now`.
 * @returns {{ label: string, state: 'overdue'|'today'|'upcoming'|'none', iso: string }}
 */
export function describeDueDate(value, { completed = false, now = new Date() } = {}) {
  const date = parseLocalDate(value);
  if (!date) return { label: '', state: 'none', iso: '' };
  const iso = toDateInputValue(value);
  const today = startOfDay(now);
  const diffDays = Math.round((date - today) / 86400000);
  const formatted = date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });

  if (completed) return { label: `Due ${formatted}`, state: 'upcoming', iso };
  if (diffDays < 0) return { label: `Overdue · ${formatted}`, state: 'overdue', iso };
  if (diffDays === 0) return { label: 'Due today', state: 'today', iso };
  if (diffDays === 1) return { label: 'Due tomorrow', state: 'upcoming', iso };
  return { label: `Due ${formatted}`, state: 'upcoming', iso };
}

/** Percent of completed items, 0..100, integer. */
export function completionPercent(stats) {
  const total = Number(stats && stats.total) || 0;
  const completed = Number(stats && stats.completed) || 0;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function debounce(fn, wait = 300) {
  let timer = null;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  debounced.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  return debounced;
}

/* ---------------------------------------------------------------------------
 * Safe DOM builder
 * ------------------------------------------------------------------------- */

const SVG_NS = 'http://www.w3.org/2000/svg';
const ALLOWED_ATTR = /^(?:aria-[a-z-]+|data-[a-z-]+|role|type|title|id|for|name|value|tabindex|disabled|checked|hidden|datetime|maxlength|placeholder|autocomplete|lang|dir)$/;

/**
 * Create an element. Text goes through textContent only; attributes must match an allow-list
 * so event-handler attributes (on*) or href/src can never be set from data.
 */
export function h(doc, tag, { className, text, attrs } = {}, children = []) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) {
      if (!ALLOWED_ATTR.test(name)) throw new Error(`Attribute not allowed: ${name}`);
      if (value === false || value === null || value === undefined) continue;
      node.setAttribute(name, value === true ? '' : String(value));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return node;
}

/** Static icon path data, never user supplied. */
export const ICONS = Object.freeze({
  check: ['M20 6 9 17l-5-5'],
  edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'],
  trash: ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6'],
  calendar: ['M8 2v4', 'M16 2v4', 'M3 10h18', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z'],
});

export function icon(doc, name) {
  const paths = ICONS[name];
  if (!paths) throw new Error(`Unknown icon: ${name}`);
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

/**
 * Build one <li> for a todo. Handlers are attached by the caller via event delegation
 * using data-action / data-id attributes.
 */
export function renderTodoItem(doc, todo, { now = new Date(), busy = false } = {}) {
  const id = String(todo.id);
  const completed = Boolean(todo.completed);
  const title = typeof todo.title === 'string' ? todo.title : '';
  const description = typeof todo.description === 'string' ? todo.description : '';
  const priority = PRIORITIES.includes(todo.priority) ? todo.priority : 'medium';
  const category = typeof todo.category === 'string' && todo.category ? todo.category : 'General';
  const due = describeDueDate(todo.due_date, { completed, now });
  const titleId = `todo-title-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;

  const checkbox = h(doc, 'input', {
    attrs: {
      type: 'checkbox',
      'data-action': 'toggle',
      'data-id': id,
      'aria-labelledby': titleId,
      checked: completed,
      disabled: busy,
    },
  });
  checkbox.checked = completed;
  const toggleLabel = h(doc, 'label', { className: 'checkbox-container' }, [
    checkbox,
    h(doc, 'span', { className: 'custom-checkbox', attrs: { 'aria-hidden': 'true' } }, [icon(doc, 'check')]),
  ]);

  const badges = h(doc, 'div', { className: 'todo-badges' }, [
    h(doc, 'span', {
      className: `badge-pill priority-badge priority-${priority}`,
      text: PRIORITY_LABELS[priority],
      attrs: { title: `Priority: ${PRIORITY_LABELS[priority]}` },
    }),
    h(doc, 'span', { className: 'badge-pill category-badge', text: category, attrs: { title: 'Category' } }),
    due.state !== 'none'
      ? h(doc, 'time', {
          className: `badge-pill date-badge${due.state === 'overdue' ? ' is-overdue' : ''}${due.state === 'today' ? ' is-today' : ''}`,
          attrs: { datetime: due.iso },
        }, [icon(doc, 'calendar'), h(doc, 'span', { text: due.label })])
      : null,
  ]);

  const body = h(doc, 'div', { className: 'todo-body' }, [
    h(doc, 'span', { className: 'todo-text', text: title, attrs: { id: titleId } }),
    description ? h(doc, 'p', { className: 'todo-description', text: description }) : null,
    badges,
  ]);

  const actions = h(doc, 'div', { className: 'todo-actions' }, [
    h(doc, 'button', {
      className: 'btn-icon-action',
      attrs: { type: 'button', 'data-action': 'edit', 'data-id': id, 'aria-label': `Edit “${title}”`, title: 'Edit', disabled: busy },
    }, [icon(doc, 'edit')]),
    h(doc, 'button', {
      className: 'btn-icon-action btn-delete',
      attrs: { type: 'button', 'data-action': 'delete', 'data-id': id, 'aria-label': `Delete “${title}”`, title: 'Delete', disabled: busy },
    }, [icon(doc, 'trash')]),
  ]);

  return h(doc, 'li', {
    className: `todo-item${completed ? ' completed' : ''}${busy ? ' is-busy' : ''}${due.state === 'overdue' ? ' is-overdue' : ''}`,
    attrs: { 'data-id': id, 'aria-busy': busy ? 'true' : null },
  }, [toggleLabel, body, actions]);
}
