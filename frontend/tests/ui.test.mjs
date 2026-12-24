import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATEGORIES,
  LIMITS,
  completionPercent,
  debounce,
  describeDueDate,
  h,
  hasActiveFilters,
  icon,
  normalizeFilters,
  pluralize,
  renderTodoItem,
  toDateInputValue,
  validateTodoInput,
} from '../js/ui.js';
import { createFakeDocument } from './fake-dom.mjs';

const valid = { title: 'Buy milk', description: '', priority: 'medium', category: 'General', due_date: '' };

describe('validateTodoInput', () => {
  test('accepts a minimal valid todo and trims values', () => {
    const r = validateTodoInput({ ...valid, title: '  Buy milk  ', description: '  2L  ' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.value, { title: 'Buy milk', description: '2L', priority: 'medium', category: 'General', due_date: null });
  });

  test('title is required and limited to 200 chars', () => {
    assert.ok(validateTodoInput({ ...valid, title: '   ' }).errors.title);
    assert.equal(validateTodoInput({ ...valid, title: 'x'.repeat(LIMITS.titleMax) }).ok, true);
    assert.ok(validateTodoInput({ ...valid, title: 'x'.repeat(LIMITS.titleMax + 1) }).errors.title);
  });

  test('description limited to 2000 chars', () => {
    assert.equal(validateTodoInput({ ...valid, description: 'd'.repeat(2000) }).ok, true);
    assert.ok(validateTodoInput({ ...valid, description: 'd'.repeat(2001) }).errors.description);
  });

  test('category 1..50 chars', () => {
    assert.ok(validateTodoInput({ ...valid, category: '' }).errors.category);
    assert.equal(validateTodoInput({ ...valid, category: 'c'.repeat(50) }).ok, true);
    assert.ok(validateTodoInput({ ...valid, category: 'c'.repeat(51) }).errors.category);
  });

  test('priority must be one of low/medium/high', () => {
    assert.ok(validateTodoInput({ ...valid, priority: 'urgent' }).errors.priority);
    for (const p of ['low', 'medium', 'high']) assert.equal(validateTodoInput({ ...valid, priority: p }).ok, true);
  });

  test('due date: empty becomes null, valid kept, invalid rejected', () => {
    assert.equal(validateTodoInput({ ...valid, due_date: '' }).value.due_date, null);
    assert.equal(validateTodoInput({ ...valid, due_date: '2026-02-28' }).value.due_date, '2026-02-28');
    assert.ok(validateTodoInput({ ...valid, due_date: '2026-02-30' }).errors.due_date);
    assert.ok(validateTodoInput({ ...valid, due_date: 'tomorrow' }).errors.due_date);
    assert.ok(validateTodoInput({ ...valid, due_date: '2026-01-01T00:00' }).errors.due_date);
  });

  test('non-string inputs do not throw', () => {
    const r = validateTodoInput({ title: 5, description: {}, category: null, priority: undefined });
    assert.equal(r.ok, false);
  });
});

describe('toDateInputValue', () => {
  test('handles dates and datetimes', () => {
    assert.equal(toDateInputValue('2026-12-24'), '2026-12-24');
    assert.equal(toDateInputValue('2026-12-24T10:00:00Z'), '2026-12-24');
    assert.equal(toDateInputValue(null), '');
    assert.equal(toDateInputValue('2026-13-01'), '');
  });
});

describe('normalizeFilters / hasActiveFilters', () => {
  test('unknown values fall back to defaults', () => {
    assert.deepEqual(normalizeFilters({ status: 'x', priority: 'urgent', category: 'Evil', sort: 'drop', search: 7 }), {
      status: 'all', priority: 'all', category: 'all', sort: 'created_desc', search: '',
    });
  });
  test('valid values pass through and search is trimmed/capped', () => {
    const f = normalizeFilters({ status: 'completed', priority: 'low', category: 'Work', sort: 'title_asc', search: `  ${'s'.repeat(300)} ` });
    assert.equal(f.status, 'completed');
    assert.equal(f.priority, 'low');
    assert.equal(f.category, 'Work');
    assert.equal(f.sort, 'title_asc');
    assert.equal(f.search.length, 200);
  });
  test('all six categories are accepted', () => {
    assert.deepEqual([...CATEGORIES], ['General', 'Personal', 'Work', 'Shopping', 'Health', 'Other']);
    for (const c of CATEGORIES) assert.equal(normalizeFilters({ category: c }).category, c);
  });
  test('hasActiveFilters ignores sort', () => {
    assert.equal(hasActiveFilters({ sort: 'title_asc' }), false);
    assert.equal(hasActiveFilters({ search: 'x' }), true);
    assert.equal(hasActiveFilters({ status: 'active' }), true);
  });
});

describe('describeDueDate', () => {
  const now = new Date(2026, 11, 24, 15, 0, 0);
  test('overdue / today / tomorrow / later / none', () => {
    assert.equal(describeDueDate('2026-12-23', { now }).state, 'overdue');
    assert.equal(describeDueDate('2026-12-24', { now }).state, 'today');
    assert.equal(describeDueDate('2026-12-25', { now }).label, 'Due tomorrow');
    assert.equal(describeDueDate('2027-01-10', { now }).state, 'upcoming');
    assert.equal(describeDueDate(null, { now }).state, 'none');
  });
  test('completed tasks are never overdue', () => {
    assert.equal(describeDueDate('2020-01-01', { now, completed: true }).state, 'upcoming');
  });
});

describe('small helpers', () => {
  test('completionPercent', () => {
    assert.equal(completionPercent({ total: 0, completed: 0 }), 0);
    assert.equal(completionPercent({ total: 3, completed: 1 }), 33);
    assert.equal(completionPercent({ total: 2, completed: 5 }), 100);
    assert.equal(completionPercent(null), 0);
  });
  test('pluralize', () => {
    assert.equal(pluralize(1, 'task'), '1 task');
    assert.equal(pluralize(2, 'task'), '2 tasks');
  });
  test('debounce collapses rapid calls and can be cancelled', async () => {
    const seen = [];
    const d = debounce((v) => seen.push(v), 15);
    d('a'); d('b'); d('c');
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(seen, ['c']);
    d('x'); d.cancel();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(seen, ['c']);
  });
});

describe('safe DOM builder', () => {
  const doc = createFakeDocument();

  test('h() puts text through textContent, never parsing markup', () => {
    const payload = '<img src=x onerror=alert(1)>';
    const el = h(doc, 'span', { text: payload });
    assert.equal(el.textContent, payload);
    assert.equal(el.children.length, 0);
  });

  test('h() refuses event handler and URL attributes', () => {
    assert.throws(() => h(doc, 'div', { attrs: { onclick: 'alert(1)' } }), /not allowed/);
    assert.throws(() => h(doc, 'a', { attrs: { href: 'javascript:alert(1)' } }), /not allowed/);
    assert.throws(() => h(doc, 'img', { attrs: { src: 'x' } }), /not allowed/);
    assert.throws(() => h(doc, 'div', { attrs: { style: 'x' } }), /not allowed/);
  });

  test('h() handles boolean attributes', () => {
    const el = h(doc, 'button', { attrs: { disabled: true, hidden: false, 'aria-label': 'x' } });
    assert.equal(el.getAttribute('disabled'), '');
    assert.equal(el.hasAttribute('hidden'), false);
    assert.equal(el.getAttribute('aria-label'), 'x');
  });

  test('icon() only knows static icons', () => {
    assert.equal(icon(doc, 'trash').tagName, 'SVG');
    assert.throws(() => icon(doc, 'nope'));
  });
});

describe('renderTodoItem', () => {
  const doc = createFakeDocument();
  const now = new Date(2026, 11, 24);
  const base = {
    id: 42,
    title: 'Write report',
    description: 'Quarterly',
    completed: false,
    priority: 'high',
    category: 'Work',
    due_date: '2026-12-20',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  };
  const all = (el) => [...el.walk()];

  test('renders title, description, badges and action controls', () => {
    const li = renderTodoItem(doc, base, { now });
    assert.equal(li.tagName, 'LI');
    assert.equal(li.getAttribute('data-id'), '42');
    assert.match(li.className, /is-overdue/);
    const text = li.textContent;
    for (const s of ['Write report', 'Quarterly', 'High', 'Work', 'Overdue']) assert.ok(text.includes(s), s);
    const actions = all(li).filter((n) => n.getAttribute('data-action')).map((n) => n.getAttribute('data-action'));
    assert.deepEqual(actions, ['toggle', 'edit', 'delete']);
    const del = all(li).find((n) => n.getAttribute('data-action') === 'delete');
    assert.equal(del.getAttribute('aria-label'), 'Delete “Write report”');
  });

  test('checkbox is labelled by the title and reflects completion', () => {
    const li = renderTodoItem(doc, { ...base, completed: true }, { now });
    const cb = all(li).find((n) => n.getAttribute('data-action') === 'toggle');
    assert.equal(cb.checked, true);
    const titleEl = all(li).find((n) => n.getAttribute('id') === cb.getAttribute('aria-labelledby'));
    assert.equal(titleEl.textContent, 'Write report');
    assert.match(li.className, /completed/);
    assert.doesNotMatch(li.className, /is-overdue/);
  });

  test('hostile strings remain inert text', () => {
    const evil = '"><script>alert(1)</script>';
    const li = renderTodoItem(doc, { ...base, id: 'x"y', title: evil, description: evil, category: evil }, { now });
    assert.ok(li.textContent.includes(evil));
    assert.ok(all(li).every((n) => n.tagName !== 'SCRIPT'));
    const title = all(li).find((n) => n.className === 'todo-text');
    assert.match(title.getAttribute('id'), /^todo-title-[A-Za-z0-9_-]+$/);
  });

  test('unknown priority and missing fields fall back safely', () => {
    const li = renderTodoItem(doc, { id: 1, title: 'T', priority: 'urgent' }, { now });
    assert.ok(li.textContent.includes('Medium'));
    assert.ok(li.textContent.includes('General'));
    assert.ok(!all(li).some((n) => n.tagName === 'TIME'));
    assert.ok(!all(li).some((n) => n.className === 'todo-description'));
  });

  test('busy items disable their controls', () => {
    const li = renderTodoItem(doc, base, { now, busy: true });
    const controls = all(li).filter((n) => n.getAttribute('data-action'));
    assert.ok(controls.every((n) => n.hasAttribute('disabled')));
    assert.equal(li.getAttribute('aria-busy'), 'true');
  });
});
