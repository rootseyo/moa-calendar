// Money attached to events: the form fields, the line in the event summary and the monthly totals.
// Copy lives here (not in translations.js) because this file is served as is in every language.
export const MAX_AMOUNT = 999_999_999_999;

export const moneyCopy = {
 ko: {
  add: '금액 추가', label: '금액', kind: '수입 또는 지출', income: '수입', expense: '지출', amount: '금액 (원)', placeholder: '예: 150,000', remove: '금액 지우기',
  received: '입금 완료', paid: '지급 완료', toReceive: '입금 예정', toPay: '지급 예정',
  markReceived: '입금 완료로 표시', markPaid: '지급 완료로 표시', markUnreceived: '입금 예정으로 되돌리기', markUnpaid: '지급 예정으로 되돌리기', saved: '금액 상태를 바꿨어요.',
  privacy: '이 캘린더를 편집할 수 있는 멤버에게만 보여요. 공유 링크와 AI 연결에는 보내지 않아요.', repeat: '반복 일정은 회차마다 이 금액이 들어가요.',
  invalid: '금액은 1원부터 999,999,999,999원까지 숫자로 입력해 주세요.',
  title: '이달의 금액', hint: '일정에 적은 금액의 합계예요. 예정 금액도 포함하고 취소한 일정은 뺐어요.', net: '차액', unpaid: '안 받은 돈', none: '해당하는 일정이 없어요.', open: '펼치기', close: '접기',
 },
 en: {
  add: 'Add amount', label: 'Amount', kind: 'Income or expense', income: 'Income', expense: 'Expense', amount: 'Amount (KRW)', placeholder: 'e.g. 150,000', remove: 'Remove amount',
  received: 'Received', paid: 'Paid', toReceive: 'To receive', toPay: 'To pay',
  markReceived: 'Mark as received', markPaid: 'Mark as paid', markUnreceived: 'Mark as not received', markUnpaid: 'Mark as not paid', saved: 'Payment status updated.',
  privacy: 'Only members who can edit this calendar see it. It is not sent to share links or AI connections.', repeat: 'Each repeated event gets this amount.',
  invalid: 'Enter a whole amount from 1 to 999,999,999,999 won.',
  title: 'Money this month', hint: 'Total of the amounts on your events, including unpaid ones. Cancelled events are left out.', net: 'Balance', unpaid: 'Not received', none: 'No matching events.', open: 'Expand', close: 'Collapse',
 },
 ja: {
  add: '金額を追加', label: '金額', kind: '収入または支出', income: '収入', expense: '支出', amount: '金額 (ウォン)', placeholder: '例: 150,000', remove: '金額を削除',
  received: '入金済み', paid: '支払済み', toReceive: '入金予定', toPay: '支払予定',
  markReceived: '入金済みにする', markPaid: '支払済みにする', markUnreceived: '入金予定に戻す', markUnpaid: '支払予定に戻す', saved: '金額の状態を変更しました。',
  privacy: 'このカレンダーを編集できるメンバーにだけ表示されます。共有リンクやAI連携には送りません。', repeat: '繰り返しの各予定にこの金額が入ります。',
  invalid: '金額は1から999,999,999,999ウォンまでの整数で入力してください。',
  title: '今月の金額', hint: '予定に入力した金額の合計です。未払い分も含み、キャンセルした予定は除きます。', net: '差額', unpaid: '未入金', none: '該当する予定はありません。', open: '開く', close: '閉じる',
 },
};
export const moneyCopyFor = locale => moneyCopy[locale] || moneyCopy.en;

export const formatWon = (amount, locale) => locale === 'ko' ? `${Math.abs(amount).toLocaleString('ko')}원` : `₩${Math.abs(amount).toLocaleString('en')}`;
// The word joiner (U+2060) keeps the sign on the same line as ₩ in narrow cards.
export const signedWon = (amount, locale) => `${amount > 0 ? '+' : amount < 0 ? '−' : ''}${amount && locale !== 'ko' ? '\u2060' : ''}${formatWon(amount, locale)}`;
const signed = money => money.kind === 'income' ? money.amount : -money.amount;
export const moneyState = (money, locale) => {
 const copy = moneyCopyFor(locale);
 return money.kind === 'income' ? (money.settled ? copy.received : copy.toReceive) : (money.settled ? copy.paid : copy.toPay);
};
export const settleLabel = (money, locale) => {
 const copy = moneyCopyFor(locale);
 return money.kind === 'income' ? (money.settled ? copy.markUnreceived : copy.markReceived) : (money.settled ? copy.markUnpaid : copy.markPaid);
};

// "150,000원" → 150000, '' → null, anything else that is not a whole won amount → NaN.
export function parseAmount(text) {
 const digits = String(text ?? '').normalize('NFKC').replace(/[\s,₩원]/g, '');
 if (!digits) return null;
 const amount = /^\d+$/.test(digits) ? Number(digits) : NaN;
 return amount >= 1 && amount <= MAX_AMOUNT ? amount : NaN;
}

// An event counts once, in the month it starts in. Expects events already in the viewer's time zone.
export function monthlyMoney(events, month) {
 const items = events.filter(event => event.money && !event.is_cancelled && event.start.slice(0, 7) === month).sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
 const filters = { income: event => event.money.kind === 'income', expense: event => event.money.kind === 'expense', net: () => true, unpaid: event => event.money.kind === 'income' && !event.money.settled };
 const sum = list => list.reduce((total, event) => total + signed(event.money), 0);
 return { count: items.length, groups: Object.fromEntries(Object.entries(filters).map(([name, test]) => { const list = items.filter(test); return [name, { total: sum(list), items: list }]; })) };
}

export function renderMoneyField(locale) {
 const copy = moneyCopyFor(locale);
 return `<button type="button" class="event-more-toggle" id="event-money-toggle" aria-expanded="false" aria-controls="event-money-panel"><span class="event-more-icon" aria-hidden="true">＋</span><span>${copy.add}</span></button>
 <fieldset id="event-money-panel" class="event-money-panel" hidden><legend>${copy.label}</legend>
  <div class="repeat-type-toggle" role="radiogroup" aria-label="${copy.kind}"><label class="repeat-type-option"><input type="radio" name="money_kind" value="income" checked><span>${copy.income}</span></label><label class="repeat-type-option"><input type="radio" name="money_kind" value="expense"><span>${copy.expense}</span></label></div>
  <label>${copy.amount}<input name="money_amount" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="${copy.placeholder}"></label>
  <div class="event-money-row"><label class="all-day-toggle"><input type="checkbox" name="money_settled"><span data-money-settled-label>${copy.received}</span></label><button type="button" class="text-button" id="event-money-remove">${copy.remove}</button></div>
  <p class="muted small">${copy.privacy} ${copy.repeat}</p>
 </fieldset>`;
}

// Connects the fields to the event form. read() gives null when empty and throws on an unreadable amount.
export function createMoneyField({ form, root, locale }) {
 const copy = moneyCopyFor(locale);
 root.innerHTML = renderMoneyField(locale);
 const toggle = root.querySelector('#event-money-toggle'), panel = root.querySelector('#event-money-panel'), amount = form.elements.money_amount;
 const open = value => { panel.hidden = !value; toggle.hidden = value; toggle.setAttribute('aria-expanded', String(value)); };
 const relabel = () => { root.querySelector('[data-money-settled-label]').textContent = form.elements.money_kind.value === 'expense' ? copy.paid : copy.received; };
 const set = money => {
  form.elements.money_kind.value = money?.kind || 'income';
  amount.value = money ? money.amount.toLocaleString('en') : '';
  form.elements.money_settled.checked = Boolean(money?.settled);
  relabel(); open(Boolean(money));
 };
 toggle.onclick = () => { open(true); amount.focus(); };
 root.querySelector('#event-money-remove').onclick = () => { set(null); toggle.focus(); };
 panel.addEventListener('change', relabel);
 // Grouping while typing would move the caret, so commas are added when leaving the field.
 amount.addEventListener('blur', () => { const value = parseAmount(amount.value); if (value) amount.value = value.toLocaleString('en'); });
 return {
  set,
  read() {
   const value = parseAmount(amount.value);
   if (value === null) return null;
   if (Number.isNaN(value)) { open(true); amount.focus(); throw new Error(copy.invalid); }
   return { kind: form.elements.money_kind.value, amount: value, settled: form.elements.money_settled.checked };
  },
 };
}

export function renderMonthlyMoney({ summary, filter, collapsed, locale, esc, dayLabel }) {
 const copy = moneyCopyFor(locale), { groups } = summary;
 const names = { income: copy.income, expense: copy.expense, net: copy.net, unpaid: copy.unpaid };
 const cards = Object.keys(names).map(name => `<button type="button" class="money-card money-${name}" data-money-filter="${name}" aria-expanded="${filter === name}" aria-controls="money-list"><span>${names[name]}</span><strong>${name === 'unpaid' ? formatWon(groups[name].total, locale) : signedWon(groups[name].total, locale)}</strong></button>`).join('');
 const list = !filter ? '' : groups[filter].items.map(event => `<li><button type="button" data-money-event="${esc(event.id)}"><span class="money-event-title">${esc(event.title)}</span><strong>${signedWon(signed(event.money), locale)}</strong><small>${esc(dayLabel(event))} · ${moneyState(event.money, locale)}</small></button></li>`).join('') || `<li class="muted small">${copy.none}</li>`;
 return `<div class="monthly-items-header"><button type="button" class="monthly-toggle-btn" data-money-toggle aria-expanded="${!collapsed}" aria-label="${copy.title} ${collapsed ? copy.open : copy.close}"><span class="monthly-toggle-icon" aria-hidden="true">${collapsed ? '▸' : '▾'}</span><h3 id="money-summary-heading">${copy.title}</h3></button></div>
 ${collapsed ? '' : `<div class="monthly-items-body"><div class="money-cards">${cards}</div><ul id="money-list" class="money-list" ${filter ? '' : 'hidden'}>${list}</ul><p class="monthly-items-hint">${copy.hint}</p></div>`}`;
}
