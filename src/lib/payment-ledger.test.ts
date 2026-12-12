import { beforeEach, describe, expect, it } from 'vitest';
import type { ClickUpComment, ClickUpTask } from './clickup';
import {
  attachmentsFromClickUpComment,
  commentLooksLikePayment,
  extractPaymentLedgerRows,
  isImageAttachment,
  ledgerAttachmentSrc,
  orderNoFromTaskTitle,
  parsePaymentAmounts,
  paymentMethodFromLabels,
  paymentMethodFromText,
  planOrder12194SameDayRepair,
  planOrder12212SameDayRepair,
  reviewSameDayPayments,
  SAME_DAY_UNCERTAIN_NOTE,
  selectCommentPaymentAmounts,
  type PaymentLedgerDraft,
} from './payment-ledger';

function task(partial: Partial<ClickUpTask> & Pick<ClickUpTask, 'id' | 'name'>): ClickUpTask {
  return {
    url: `https://app.clickup.com/t/${partial.id}`,
    custom_fields: [],
    ...partial,
  };
}

function labels(names: string[]) {
  return {
    id: 'payment',
    name: 'Payment',
    type: 'labels',
    value: names.map((label, index) => `opt-${index}`),
    type_config: {
      options: names.map((label, index) => ({ id: `opt-${index}`, label })),
    },
  };
}

const shirley = task({
  id: 'z94x8e8u0a',
  name: '12104 - Shirley Ho & Billy Yu 6808 6996 - 20261122 45ml 110樽 + 25ml 50樽',
  date_updated: '1793182594511',
  custom_fields: [
    labels(['Full Paid']),
    { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1792180800000' },
    { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '6288.5' },
    { id: 'ord', name: 'Order #', type: 'short_text', value: '12104' },
  ],
});

const fullPaymentComment: ClickUpComment = {
  id: '1100780000247383',
  comment_text: 'image.png\n100% Full payment\n',
  date: '1792255649598',
  comment: [
    { text: 'image.png' },
    { text: '\n' },
    { text: '100% Full payment' },
    {
      type: 'image',
      text: 'image.png',
      image: {
        id: 'img-1',
        name: 'image.png',
        url: 'https://attachments.example/image.png',
      },
    },
  ],
};

describe('orderNoFromTaskTitle', () => {
  it('reads the title prefix and ignores the phone', () => {
    expect(orderNoFromTaskTitle('12104 - Shirley Ho & Billy Yu 6808 6996 - 20261122')).toBe('12104');
    expect(orderNoFromTaskTitle('10949-Helen and Brian 62373086 - 20261104')).toBe('10949');
    expect(orderNoFromTaskTitle('散水 - 11931-Anne Siu 9878 1105')).toBe('11931');
    expect(orderNoFromTaskTitle('12046 01 - 陳小姐/黃太 - 9429 5818')).toBe('12046');
  });

  it('falls back to the Order # field', () => {
    expect(orderNoFromTaskTitle('no digits here', '12104')).toBe('12104');
  });
});

/** Order 11124, 2026-10-24. One comment; the ledger was booking 5337 + 1835 + 1835. */
const ORDER_11124_ADDON_NOTES =
  '加單金額：$1,835；原單已標記 100% Full Paid，因此只記錄加單金額，未加入尾數欄位。 · 【🔁 回禮樽訂單尾數確認】 · 加單金額：$1,835 · 總額：$5,337 · 轉數快 FPS ID：110700226 (Honour Label Limited)';

describe('parsePaymentAmounts', () => {
  it('keeps payment totals and skips per-bottle prices', () => {
    expect(parsePaymentAmounts('已付 $829.40')).toEqual([829.4]);
    expect(parsePaymentAmounts('總額：$6,288.90')).toEqual([6288.9]);
    expect(parsePaymentAmounts('$4,976@$41.47/樽 (原價$45/樽)')).toEqual([4976]);
  });

  it('still lists every dollar figure, including a repeated 加單金額 and the 總額', () => {
    expect(parsePaymentAmounts(ORDER_11124_ADDON_NOTES)).toEqual([1835, 1835, 5337]);
  });

  it('reads a bare payment amount and ignores dates, percents, and per-bottle prices', () => {
    expect(parsePaymentAmounts('1st payment 7866, 02-11-2026 ; [100% payment]')).toEqual([7866]);
    expect(parsePaymentAmounts('payment 7,866')).toEqual([7866]);
    expect(parsePaymentAmounts('first payment 7866.5')).toEqual([7866.5]);
    expect(parsePaymentAmounts('2nd payment 500')).toEqual([500]);
    expect(parsePaymentAmounts('[100% payment]')).toEqual([]);
    expect(parsePaymentAmounts('payment 45/樽')).toEqual([]);
    expect(parsePaymentAmounts('payment 45樽')).toEqual([]);
    expect(parsePaymentAmounts('1st payment 7866 ($45/樽)')).toEqual([7866]);
  });
});

describe('selectCommentPaymentAmounts', () => {
  it('books the 加單金額 once and ignores 總額 on the order 11124 notes', () => {
    expect(selectCommentPaymentAmounts(ORDER_11124_ADDON_NOTES)).toEqual([1835]);
  });

  it('dedupes a repeated 加單金額 and keeps two different add-on figures', () => {
    expect(selectCommentPaymentAmounts('加单金额：HK$200.00\n加单金额：$200\n總額：$900')).toEqual([200]);
    expect(selectCommentPaymentAmounts('加單金額：$100\n加單金額：$40\n總額：$9,000')).toEqual([100, 40]);
    expect(selectCommentPaymentAmounts('加單金額：$45/樽\n總額：$900')).toEqual([]);
    expect(selectCommentPaymentAmounts('已付 $100 · 尾數 $40')).toEqual([100, 40]);
  });
});

describe('attachment previews', () => {
  it('keeps every photo even when ClickUp names them all image.png', () => {
    const files = attachmentsFromClickUpComment({
      id: 'c1',
      comment_text: 'image.png\nimage.png\nFull payment\n',
      comment: [
        {
          type: 'image',
          text: 'image.png',
          image: {
            id: 'a',
            name: 'image.png',
            url: 'https://cdn.example/a.png',
            thumbnail_small: 'https://cdn.example/a-thumb.png',
          },
        },
        {
          type: 'image',
          text: 'image.png',
          image: { id: 'b', name: 'image.png', url: 'https://cdn.example/b.png' },
        },
      ],
    });
    expect(files.map((file) => file.url)).toEqual(['https://cdn.example/a.png', 'https://cdn.example/b.png']);
    expect(files[0].thumbnail_url).toBe('https://cdn.example/a-thumb.png');
    expect(isImageAttachment(files[0])).toBe(true);
    expect(isImageAttachment({ name: 'note.pdf', url: 'https://cdn.example/note.pdf' })).toBe(false);
    expect(isImageAttachment({ name: 'image.png', url: '' })).toBe(false);
    expect(ledgerAttachmentSrc(4, 0, files[0], 'thumb')).toBe('https://cdn.example/a-thumb.png');
    expect(
      ledgerAttachmentSrc(4, 1, {
        name: 'image.png',
        url: 'https://t1.p.clickup-attachments.com/t1/x/image.png',
      }, 'full'),
    ).toBe('/api/payment-ledger/files?id=4&index=1&variant=full');
    expect(isClickUpSafe('https://evil.com/image.png')).toBe(false);
  });
});

function isClickUpSafe(url: string): boolean {
  return ledgerAttachmentSrc(1, 0, { name: 'image.png', url }, 'full').startsWith('/api/');
}

describe('extractPaymentLedgerRows', () => {
  it('maps the first payment installment and folds the receipt comment into that row', () => {
    const rows = extractPaymentLedgerRows(shirley, [
      fullPaymentComment,
      { id: 'plain', comment_text: 'image.png\n', date: '1793005316928' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dedupe_key: 'installment:z94x8e8u0a:1',
      paid_date: '2026-10-17',
      amount: 6288.5,
      order_no: '12104',
      source: 'installment',
      link: 'https://app.clickup.com/t/z94x8e8u0a',
    });
    expect(rows[0].category).toBe('回禮');
    expect(rows[0].notes).toContain('Full Paid');
    expect(rows[0].notes).toContain('100% Full payment');
    expect(rows[0].attachments).toEqual([
      { name: 'image.png', url: 'https://attachments.example/image.png', id: 'img-1' },
    ]);
  });

  it('keeps a second installment and extra-charge comments as separate rows', () => {
    const helen = task({
      id: '86eyk490j',
      name: '10949-Helen and Brian 62373086 - 20261104 45ml, 120樽 > 140樽',
      custom_fields: [
        labels(['Full Paid']),
        { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1786305600000' },
        { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '4976' },
        { id: 'd2', name: '第二次Payment日期', type: 'date', value: '1790625600000' },
        { id: 'a2', name: '第2次Payment($)', type: 'number', value: '1658.8' },
      ],
    });
    const rows = extractPaymentLedgerRows(helen, [
      {
        id: 'c-extra',
        comment_text: 'image.png\n加20樽金額\n',
        date: '1792057457734',
      },
      {
        id: 'c-file',
        comment_text: 'Helen and Brian Full Payment.jpeg\nHelen and Brian Full Payment\n',
        date: '1786364209075',
      },
      {
        id: 'c-paid',
        comment_text: '已付 $829.40',
        date: '1790651369825',
      },
    ]);
    const byKey = Object.fromEntries(rows.map((row) => [row.dedupe_key, row]));
    expect(byKey['installment:86eyk490j:1']).toMatchObject({
      paid_date: '2026-08-10',
      amount: 4976,
      order_no: '10949',
    });
    expect(byKey['installment:86eyk490j:1'].attachments.map((item) => item.name)).toContain(
      'Helen and Brian Full Payment.jpeg',
    );
    expect(byKey['installment:86eyk490j:2']).toMatchObject({
      paid_date: '2026-09-29',
      amount: 1658.8,
      order_no: '10949',
    });
    expect(byKey['comment:86eyk490j:c-extra']).toMatchObject({
      paid_date: '2026-10-15',
      amount: null,
      order_no: '10949',
      notes: '加20樽金額',
    });
    expect(byKey['comment:86eyk490j:c-paid']).toMatchObject({
      amount: 829.4,
      notes: '已付 $829.40',
    });
    expect(rows.filter((row) => row.dedupe_key.startsWith('comment:86eyk490j:c-file'))).toHaveLength(0);
  });

  it('does not insert the same comment or installment twice', () => {
    const once = extractPaymentLedgerRows(shirley, [fullPaymentComment]);
    const twice = extractPaymentLedgerRows(shirley, [fullPaymentComment, fullPaymentComment]);
    expect(once.map((row) => row.dedupe_key)).toEqual(twice.map((row) => row.dedupe_key));
    expect(new Set(twice.map((row) => row.dedupe_key)).size).toBe(twice.length);
  });

  it('ignores quotation dumps, unpaid labels, and bare screenshots', () => {
    expect(commentLooksLikePayment('image.png\n', ['image.png'])).toBe(false);
    const quote = `【即食燕窩回禮 Confirmation】\n總額：$4,976\nFPS 識別碼: 110700226\n原價$45/樽\n${'x'.repeat(200)}`;
    expect(commentLooksLikePayment(quote, [])).toBe(false);
    const unpaid = task({
      id: 'unpaid',
      name: '12165 - Joyce',
      custom_fields: [labels(['未付款'])],
    });
    expect(extractPaymentLedgerRows(unpaid, [])).toEqual([]);
  });

  it('books order 11124 加單 notes as one row for 1835', () => {
    const rows = extractPaymentLedgerRows(task({ id: 't11124', name: '11124 - wedding 回禮' }), [
      {
        id: 'c11124',
        comment_text: ORDER_11124_ADDON_NOTES,
        date: '1792814400000',
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dedupe_key: 'comment:t11124:c11124',
      paid_date: '2026-10-24',
      amount: 1835,
      order_no: '11124',
      source: 'comment',
      category: '回禮',
    });
    expect(rows[0].notes).toContain('加單金額：$1,835');
    expect(rows[0].notes).toContain('總額：$5,337');
    expect(rows[0].payment_method).toBeNull();
    expect(rows.some((row) => row.amount === 5337)).toBe(false);
  });

  it('keeps the 加單 row beside an installment and does not book 總額', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 't11124b',
        name: '11124 - wedding 回禮',
        custom_fields: [
          labels(['Full Paid']),
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1792180800000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '3502' },
        ],
      }),
      [{ id: 'c11124', comment_text: ORDER_11124_ADDON_NOTES, date: '1792814400000' }],
    );
    expect(rows.map((row) => [row.source, row.amount, row.dedupe_key])).toEqual([
      ['installment', 3502, 'installment:t11124b:1'],
      ['comment', 1835, 'comment:t11124b:c11124'],
    ]);
  });

  it('still records each amount when one comment lists two different payments', () => {
    const rows = extractPaymentLedgerRows(task({ id: 'multi', name: '12001 - two payments' }), [
      { id: 'c', comment_text: '已付 $100 · 尾數 $40', date: '1792255649598' },
    ]);
    expect(rows.map((row) => [row.dedupe_key, row.amount])).toEqual([
      ['comment:multi:c:0', 100],
      ['comment:multi:c:1', 40],
    ]);
  });

  it('keeps distinct 加單金額 figures and still ignores 總額', () => {
    const rows = extractPaymentLedgerRows(task({ id: 'addon2', name: '11125' }), [
      { id: 'c', comment_text: '加單金額：$100\n加單金額：$40\n總額：$9,000', date: '1792255649598' },
    ]);
    expect(rows.map((row) => row.amount)).toEqual([100, 40]);
    expect(rows.map((row) => row.dedupe_key)).toEqual(['comment:addon2:c:0', 'comment:addon2:c:1']);
    expect(rows.some((row) => row.amount === 9000)).toBe(false);
  });

  it('records a paid label even before an amount is filled in', () => {
    const labeled = task({
      id: 'label-only',
      name: '12042 - Bonnie',
      custom_fields: [labels(['50% payment', 'FPS'])],
    });
    const rows = extractPaymentLedgerRows(labeled, []);
    expect(rows).toHaveLength(1);
    expect(rows[0].notes).toContain('50% payment');
    expect(rows[0].notes).toContain('FPS');
    expect(rows[0].amount).toBeNull();
    expect(rows[0].payment_method).toBe('FPS');
  });
});

describe('付款方式', () => {
  it('reads one method from a Payment label and ignores status labels', () => {
    expect(paymentMethodFromLabels(['50% payment', 'FPS'])).toBe('FPS');
    expect(paymentMethodFromLabels(['Full Paid', '銀行轉賬'])).toBe('轉帳');
    expect(paymentMethodFromLabels(['未付款'])).toBeNull();
    expect(paymentMethodFromLabels(['FPS', '銀行轉賬'])).toBeNull();
  });

  it('reads FPS, 轉帳, PayMe, cheque, and cash from comment text', () => {
    expect(paymentMethodFromText('客人用轉數快付款')).toBe('FPS');
    expect(paymentMethodFromText('FPS')).toBe('FPS');
    expect(paymentMethodFromText('銀行轉帳')).toBe('轉帳');
    expect(paymentMethodFromText('銀行轉賬 $1,000')).toBe('轉帳');
    expect(paymentMethodFromText('Bank transfer')).toBe('轉帳');
    expect(paymentMethodFromText('PayMe 收款')).toBe('PayMe');
    expect(paymentMethodFromText('100% Full payment')).toBeNull();
    expect(paymentMethodFromText('支票')).toBe('支票');
    expect(paymentMethodFromText('現金 $500')).toBe('現金');
    expect(paymentMethodFromText('credit card')).toBe('信用卡');
    expect(paymentMethodFromText('已付 $100')).toBeNull();
  });

  it('does not treat the company FPS ID as the payment method', () => {
    expect(paymentMethodFromText('轉數快 FPS ID：110700226 (Honour Label Limited)')).toBeNull();
    expect(paymentMethodFromText('FPS 識別碼: 110700226')).toBeNull();
    expect(paymentMethodFromText(ORDER_11124_ADDON_NOTES)).toBeNull();
    expect(paymentMethodFromText('用轉數快付款，FPS ID：110700226')).toBe('FPS');
  });

  it('leaves the cell blank when the text names two methods', () => {
    expect(paymentMethodFromText('FPS 或 銀行轉帳')).toBeNull();
  });

  it('stores 轉帳 from a comment and folds it onto an installment that has no method', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 'method-fold',
        name: '12088 - transfer',
        custom_fields: [
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1792180800000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '1000' },
        ],
      }),
      [{ id: 'c', comment_text: '銀行轉帳\n已付 $1000', date: '1792255649598' }],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('installment');
    expect(rows[0].payment_method).toBe('轉帳');
  });

  it('keeps the Payment label when a folded comment does not name a method', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 'method-label',
        name: '12089 - fps',
        custom_fields: [
          labels(['Full Paid', 'FPS']),
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1792180800000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '1000' },
        ],
      }),
      [{ id: 'c', comment_text: '已付 $1000\nimage.png', date: '1792255649598' }],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].payment_method).toBe('FPS');
  });

  it('reads the method from a receipt filename', () => {
    const rows = extractPaymentLedgerRows(task({ id: 'file-method', name: '12100' }), [
      {
        id: 'c',
        comment_text: '已付 $200',
        date: '1792255649598',
        comment: [
          {
            type: 'image',
            text: 'PayMe.png',
            image: { name: 'PayMe.png', url: 'https://cdn.example/payme.png' },
          },
        ],
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].payment_method).toBe('PayMe');
  });
});

function draft(partial: Partial<PaymentLedgerDraft> & Pick<PaymentLedgerDraft, 'dedupe_key'>): PaymentLedgerDraft {
  return {
    paid_date: '2026-08-10',
    amount: null,
    order_no: '10949',
    notes: '',
    link: '',
    attachments: [],
    clickup_task_id: 't',
    source: partial.dedupe_key.startsWith('comment') ? 'comment' : 'installment',
    category: '回禮',
    payment_method: null,
    ...partial,
  };
}

const receiptFile = { name: 'receipt.png', url: 'https://cdn.example/receipt.png' };

describe('reviewSameDayPayments', () => {
  const first = draft({
    dedupe_key: 'installment:t:1',
    paid_date: '2026-08-10',
    amount: 1000,
    notes: '第一次付款',
  });
  const second = draft({
    dedupe_key: 'installment:t:2',
    paid_date: '2026-09-29',
    amount: 500,
    notes: '第二次付款',
  });

  it('treats an amount within $1 as one payment and folds onto that installment', () => {
    const comment = draft({
      dedupe_key: 'comment:t:c',
      paid_date: '2026-08-10',
      amount: 1000.8,
      notes: '已付 $1000.80',
      attachments: [receiptFile],
    });
    expect(reviewSameDayPayments(comment, [first, second])).toEqual({
      decision: 'one',
      dedupe_key: 'installment:t:1',
    });
    expect(reviewSameDayPayments({ ...comment, amount: 1001 }, [first])).toEqual({
      decision: 'one',
      dedupe_key: 'installment:t:1',
    });
  });

  it('keeps a different amount, 加單, or 尾數 as its own row', () => {
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:diff',
          paid_date: '2026-08-10',
          amount: 829.4,
          notes: '已付 $829.40',
          attachments: [receiptFile],
        }),
        [first, second],
      ),
    ).toEqual({ decision: 'two' });
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:addon',
          paid_date: '2026-08-10',
          amount: 1000,
          notes: '加單金額：$1,000',
          attachments: [receiptFile],
        }),
        [first],
      ),
    ).toEqual({ decision: 'two' });
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:balance',
          paid_date: '2026-09-29',
          amount: 500,
          notes: '尾數 $500',
          attachments: [receiptFile],
        }),
        [first, second],
      ),
    ).toEqual({ decision: 'two' });
    expect(
      reviewSameDayPayments(
        draft({ dedupe_key: 'comment:t:far', paid_date: '2026-08-10', amount: 1001.01, notes: '已付 $1001.01' }),
        [first],
      ),
    ).toEqual({ decision: 'two' });
  });

  it('folds a Full/50% receipt or a named installment receipt when there is no separate amount', () => {
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:full',
          paid_date: '2026-08-10',
          notes: '100% Full payment',
          attachments: [receiptFile],
        }),
        [first, second],
      ),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t:1' });
    const secondSameDay = { ...second, paid_date: '2026-08-10' };
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:slot2',
          paid_date: '2026-08-10',
          notes: '第二次收據',
          attachments: [receiptFile],
        }),
        [first, secondSameDay],
      ),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t:2' });
  });

  it('folds order 12212 when the comment says 1st payment 7866 and 100% with no currency symbol', () => {
    const installment = draft({
      dedupe_key: 'installment:t12212:1',
      paid_date: '2026-11-02',
      amount: 7866,
      order_no: '12212',
      notes: 'Full Paid · 第一次付款 · 100% full payment',
    });
    const other = draft({
      dedupe_key: 'installment:t12212:2',
      paid_date: '2026-11-02',
      amount: 4000,
      order_no: '12212',
      notes: '第二次付款',
    });
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t12212:c',
          paid_date: '2026-11-02',
          amount: null,
          order_no: '12212',
          notes: '1st payment 7866, 02-11-2026 ; [100% payment]',
          attachments: [receiptFile],
        }),
        [installment, other],
      ),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t12212:1' });
  });

  it('treats English installment names and 100% as a full receipt', () => {
    const firstSame = { ...first, paid_date: '2026-08-10' };
    const secondSame = { ...second, paid_date: '2026-08-10' };
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:second',
          paid_date: '2026-08-10',
          notes: '2nd payment receipt',
          attachments: [receiptFile],
        }),
        [firstSame, secondSame],
      ),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t:2' });
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:hundred',
          paid_date: '2026-08-10',
          notes: '[100% payment]',
          attachments: [receiptFile],
        }),
        [first],
      ),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t:1' });
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:hundred-both',
          paid_date: '2026-08-10',
          notes: '[100% payment]',
          attachments: [receiptFile],
        }),
        [firstSame, secondSame],
      ),
    ).toEqual({ decision: 'uncertain' });
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:different',
          paid_date: '2026-11-02',
          notes: '1st payment 5000 ; [100% payment]',
          attachments: [receiptFile],
        }),
        [
          draft({
            dedupe_key: 'installment:t:1',
            paid_date: '2026-11-02',
            amount: 7866,
            notes: '第一次付款',
          }),
        ],
      ),
    ).toEqual({ decision: 'two' });
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:21st',
          paid_date: '2026-08-10',
          notes: '21st payment',
          attachments: [receiptFile],
        }),
        [first],
      ),
    ).toEqual({ decision: 'uncertain' });
  });

  it('uses a bare number that matches exactly one same-day installment', () => {
    const firstSame = { ...first, paid_date: '2026-08-10' };
    const secondSame = { ...second, paid_date: '2026-08-10' };
    expect(
      reviewSameDayPayments(
        draft({ dedupe_key: 'comment:t:echo', paid_date: '2026-08-10', notes: 'received 1000 today' }),
        [firstSame, secondSame],
      ),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t:1' });
    expect(
      reviewSameDayPayments(
        draft({ dedupe_key: 'comment:t:nomatch', paid_date: '2026-08-10', notes: 'ref 1234' }),
        [firstSame, secondSame],
      ),
    ).toEqual({ decision: 'uncertain' });
  });

  it('does not treat a same-day comment as the installment when the link is unclear', () => {
    expect(
      reviewSameDayPayments(
        draft({
          dedupe_key: 'comment:t:vague',
          paid_date: '2026-08-10',
          notes: '銀行轉帳',
          attachments: [{ name: 'image.png', url: '' }],
        }),
        [first, second],
      ),
    ).toEqual({ decision: 'uncertain' });
    expect(
      reviewSameDayPayments(
        draft({ dedupe_key: 'comment:t:other', paid_date: '2026-10-18', notes: '100% Full payment' }),
        [first],
      ),
    ).toEqual({ decision: 'not-same-day' });
  });
});

describe('same-day ledger rows', () => {
  it('folds a same-day receipt when the amount is within $1', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 'near',
        name: '12010',
        custom_fields: [
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1786305600000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '1000' },
        ],
      }),
      [
        {
          id: 'c',
          comment_text: '已付 $1000.80\nimage.png',
          date: '1786364209075',
          comment: [
            {
              type: 'image',
              text: 'image.png',
              image: { id: 'r1', name: 'image.png', url: 'https://cdn.example/r.png' },
            },
          ],
        },
      ],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dedupe_key: 'installment:near:1',
      paid_date: '2026-08-10',
      amount: 1000,
      source: 'installment',
    });
    expect(rows[0].attachments.map((item) => item.url)).toEqual(['https://cdn.example/r.png']);
    expect(rows[0].notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
  });

  it('keeps a same-day 尾數 receipt on its own row even when the amount matches', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 'bal',
        name: '12011',
        custom_fields: [
          { id: 'd2', name: '第二次Payment日期', type: 'date', value: '1790625600000' },
          { id: 'a2', name: '第2次Payment($)', type: 'number', value: '500' },
        ],
      }),
      [
        {
          id: 'c',
          comment_text: '尾數 $500\nreceipt.png',
          date: '1790651369825',
          comment: [
            {
              type: 'image',
              text: 'receipt.png',
              image: { id: 'b1', name: 'receipt.png', url: 'https://cdn.example/balance.png' },
            },
          ],
        },
      ],
    );
    const installment = rows.find((row) => row.source === 'installment');
    const comment = rows.find((row) => row.source === 'comment');
    expect(installment?.attachments).toEqual([]);
    expect(installment?.notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(comment).toMatchObject({
      dedupe_key: 'comment:bal:c',
      paid_date: '2026-09-29',
      amount: 500,
    });
    expect(comment?.attachments.map((item) => item.url)).toEqual(['https://cdn.example/balance.png']);
    expect(comment?.notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
  });

  it('keeps a same-day 加單 row and still books only the add-on amount', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 'addon-day',
        name: '11124 - wedding 回禮',
        custom_fields: [
          labels(['Full Paid']),
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1792814400000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '1835' },
        ],
      }),
      [{ id: 'c11124', comment_text: ORDER_11124_ADDON_NOTES, date: '1792814400000' }],
    );
    expect(rows.map((row) => [row.source, row.amount, row.dedupe_key])).toEqual([
      ['installment', 1835, 'installment:addon-day:1'],
      ['comment', 1835, 'comment:addon-day:c11124'],
    ]);
    expect(rows.some((row) => row.amount === 5337)).toBe(false);
    expect(rows.some((row) => row.notes.includes(SAME_DAY_UNCERTAIN_NOTE))).toBe(false);
  });

  it('leaves both rows and writes the uncertain note when the same day is not enough', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 'unsure',
        name: '12012',
        custom_fields: [
          labels(['Full Paid']),
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1786305600000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '4976' },
          { id: 'd2', name: '第二次Payment日期', type: 'date', value: '1790625600000' },
          { id: 'a2', name: '第2次Payment($)', type: 'number', value: '1658.8' },
        ],
      }),
      [
        {
          id: 'c',
          comment_text: '銀行轉帳\nimage.png',
          date: '1786364209075',
        },
      ],
    );
    const first = rows.find((row) => row.dedupe_key === 'installment:unsure:1');
    const second = rows.find((row) => row.dedupe_key === 'installment:unsure:2');
    const comment = rows.find((row) => row.source === 'comment');
    expect(comment).toMatchObject({
      dedupe_key: 'comment:unsure:c',
      paid_date: '2026-08-10',
      amount: null,
      notes: `銀行轉帳 · ${SAME_DAY_UNCERTAIN_NOTE}`,
    });
    expect(comment?.attachments.map((item) => item.name)).toEqual(['image.png']);
    expect(first?.notes).toBe(`Full Paid · 第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`);
    expect(second?.notes).toBe('Full Paid · 第二次付款');
    expect(second?.paid_date).toBe('2026-09-29');
  });

  it('folds the order 12212 comment into the installment and keeps the receipt', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 't12212',
        name: '12212',
        custom_fields: [
          labels(['Full Paid', '100% full payment']),
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1793548800000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '7866' },
        ],
      }),
      [
        {
          id: 'c12212',
          comment_text: '1st payment 7866, 02-11-2026 ; [100% payment]\nreceipt.png',
          date: '1793548800000',
          comment: [
            {
              type: 'image',
              text: 'receipt.png',
              image: { id: 'r12212', name: 'receipt.png', url: 'https://cdn.example/12212.png' },
            },
          ],
        },
      ],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dedupe_key: 'installment:t12212:1',
      paid_date: '2026-11-02',
      amount: 7866,
      order_no: '12212',
      source: 'installment',
    });
    expect(rows[0].notes).toContain('1st payment 7866, 02-11-2026 ; [100% payment]');
    expect(rows[0].notes).toContain('Full Paid');
    expect(rows[0].notes).toContain('第一次付款');
    expect(rows[0].notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(rows[0].attachments.map((item) => item.url)).toEqual(['https://cdn.example/12212.png']);
  });
});

describe('planOrder12212SameDayRepair', () => {
  const receipt = { name: 'receipt.png', url: 'https://cdn.example/12212.png' };

  it('merges the stored uncertain pair for order 12212 and leaves every other row', () => {
    const plan = planOrder12212SameDayRepair([
      draft({
        dedupe_key: 'installment:t12212:1',
        paid_date: '2026-11-02',
        amount: 7866,
        order_no: '12212',
        notes: `Full Paid · 第一次付款 · 100% full payment · ${SAME_DAY_UNCERTAIN_NOTE}`,
        clickup_task_id: 't12212',
        source: 'installment',
        category: '燕窩',
      }),
      draft({
        dedupe_key: 'comment:t12212:c',
        paid_date: '2026-11-02',
        amount: null,
        order_no: '12212',
        notes: `1st payment 7866, 02-11-2026 ; [100% payment] · ${SAME_DAY_UNCERTAIN_NOTE}`,
        attachments: [receipt],
        clickup_task_id: 't12212',
        source: 'comment',
        link: 'https://app.clickup.com/t/t12212?comment=c',
      }),
      draft({
        dedupe_key: 'comment:t12212:plain',
        paid_date: '2026-11-02',
        amount: null,
        order_no: '12212',
        notes: '1st payment 7866, 02-11-2026 ; [100% payment]',
        attachments: [receipt],
        clickup_task_id: 't12212',
        source: 'comment',
      }),
      draft({
        dedupe_key: 'installment:t12212:2',
        paid_date: '2026-11-03',
        amount: 200,
        order_no: '12212',
        notes: '第二次付款',
        clickup_task_id: 't12212',
        source: 'installment',
      }),
      draft({
        dedupe_key: 'comment:t12212:addon',
        paid_date: '2026-11-03',
        amount: 200,
        order_no: '12212',
        notes: `加單金額：$200 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        clickup_task_id: 't12212',
        source: 'comment',
      }),
      draft({
        dedupe_key: 'comment:other:c',
        paid_date: '2026-11-02',
        amount: null,
        order_no: '12012',
        notes: `1st payment 7866 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        attachments: [receipt],
        clickup_task_id: 'other',
        source: 'comment',
      }),
      draft({
        dedupe_key: 'installment:other:1',
        paid_date: '2026-11-02',
        amount: 7866,
        order_no: '12012',
        notes: `第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        clickup_task_id: 'other',
        source: 'installment',
      }),
    ]);

    expect(plan.delete_keys).toEqual(['comment:t12212:c']);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0]).toMatchObject({
      dedupe_key: 'installment:t12212:1',
      amount: 7866,
      category: '燕窩',
      source: 'installment',
    });
    expect(plan.updates[0].notes).toContain('1st payment 7866, 02-11-2026 ; [100% payment]');
    expect(plan.updates[0].notes).toContain('Full Paid');
    expect(plan.updates[0].notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(plan.updates[0].attachments).toEqual([receipt]);
    expect(plan.updates[0].link).toBe('');
  });
});

describe('order 12194 partial same-day fold', () => {
  const day = '2026-11-02';
  const receipt = { name: 'receipt.png', url: 'https://cdn.example/12194.png' };
  const installment = () =>
    draft({
      dedupe_key: 'installment:t12194:1',
      paid_date: day,
      amount: 2000,
      order_no: '12194',
      notes: '已付部分 · 第一次付款',
      clickup_task_id: 't12194',
      source: 'installment',
    });
  const partialComment = (notes: string, extra: Partial<PaymentLedgerDraft> = {}) =>
    draft({
      dedupe_key: 'comment:t12194:c',
      paid_date: day,
      amount: null,
      order_no: '12194',
      notes,
      attachments: [receipt],
      clickup_task_id: 't12194',
      source: 'comment',
      ...extra,
    });

  it('folds partial-payment wording onto the only same-day installment', () => {
    for (const notes of ['已支付部份金額', '已付部分', '已付部份', '部份金額', '部分']) {
      expect(reviewSameDayPayments(partialComment(notes), [installment()])).toEqual({
        decision: 'one',
        dedupe_key: 'installment:t12194:1',
      });
    }
    expect(
      reviewSameDayPayments(partialComment(`已支付部份金額 · ${SAME_DAY_UNCERTAIN_NOTE}`), [installment()]),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t12194:1' });
    expect(
      reviewSameDayPayments(partialComment('已付部份', { attachments: [] }), [
        draft({
          dedupe_key: 'installment:t12194:2',
          paid_date: day,
          amount: 2000,
          order_no: '12194',
          notes: '2nd payment',
          source: 'installment',
        }),
      ]),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t12194:2' });
    const later = draft({
      dedupe_key: 'installment:t12194:2',
      paid_date: '2026-11-03',
      amount: 1735,
      order_no: '12194',
      notes: '第二次付款',
      source: 'installment',
    });
    expect(reviewSameDayPayments(partialComment('已支付部份金額'), [installment(), later])).toEqual({
      decision: 'one',
      dedupe_key: 'installment:t12194:1',
    });
    expect(
      reviewSameDayPayments(partialComment('已支付部份金額 $2001', { amount: 2001 }), [installment()]),
    ).toEqual({ decision: 'one', dedupe_key: 'installment:t12194:1' });
  });

  it('keeps 加單, 尾數, and a conflicting amount as two payments', () => {
    expect(
      reviewSameDayPayments(
        partialComment('已支付部份金額 · 加單金額：$2,000', { amount: 2000 }),
        [installment()],
      ),
    ).toEqual({ decision: 'two' });
    expect(
      reviewSameDayPayments(partialComment('已付部分 · 尾數', { amount: 2000 }), [installment()]),
    ).toEqual({ decision: 'two' });
    expect(
      reviewSameDayPayments(partialComment('已支付部份金額 $3735', { amount: 3735 }), [installment()]),
    ).toEqual({ decision: 'two' });
    expect(
      reviewSameDayPayments(partialComment('已支付部份金額 $3735'), [installment()]),
    ).toEqual({ decision: 'two' });
  });

  it('stays uncertain for two same-day installments, a vague transfer, or an installment with no slot or amount', () => {
    const second = draft({
      dedupe_key: 'installment:t12194:2',
      paid_date: day,
      amount: 1735,
      order_no: '12194',
      notes: '第二次付款',
      source: 'installment',
    });
    expect(reviewSameDayPayments(partialComment('已支付部份金額'), [installment(), second])).toEqual({
      decision: 'uncertain',
    });
    expect(
      reviewSameDayPayments(
        partialComment('銀行轉帳', {
          attachments: [{ name: 'image.png', url: 'https://cdn.example/bank.png' }],
        }),
        [installment()],
      ),
    ).toEqual({ decision: 'uncertain' });
    expect(
      reviewSameDayPayments(partialComment('已支付部份金額'), [
        draft({ ...installment(), notes: '已付部分' }),
      ]),
    ).toEqual({ decision: 'uncertain' });
    expect(
      reviewSameDayPayments(partialComment('已支付部份金額'), [
        draft({ ...installment(), amount: null }),
      ]),
    ).toEqual({ decision: 'uncertain' });
  });

  it('folds the ClickUp comment into the installment and keeps the receipt', () => {
    const rows = extractPaymentLedgerRows(
      task({
        id: 't12194',
        name: '12194',
        custom_fields: [
          labels(['已付部分']),
          { id: 'd1', name: '第一次Payment日期', type: 'date', value: '1793548800000' },
          { id: 'a1', name: '第一次Payment ($)', type: 'number', value: '2000' },
        ],
      }),
      [
        {
          id: 'c12194',
          comment_text: '已支付部份金額\nimage.png',
          date: '1793548800000',
          comment: [
            {
              type: 'image',
              text: 'image.png',
              image: { id: 'r12194', name: 'image.png', url: 'https://cdn.example/12194.png' },
            },
          ],
        },
      ],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dedupe_key: 'installment:t12194:1',
      paid_date: day,
      amount: 2000,
      order_no: '12194',
      source: 'installment',
    });
    expect(rows[0].notes).toContain('已支付部份金額');
    expect(rows[0].notes).toContain('已付部分');
    expect(rows[0].notes).toContain('第一次付款');
    expect(rows[0].notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(rows[0].attachments.map((item) => item.url)).toEqual(['https://cdn.example/12194.png']);
  });

  it('merges the stored uncertain pair and leaves 加單 and other orders', () => {
    const plan = planOrder12194SameDayRepair([
      draft({
        dedupe_key: 'installment:t12194:1',
        paid_date: day,
        amount: 2000,
        order_no: '12194',
        notes: `已付部分 · 第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        clickup_task_id: 't12194',
        source: 'installment',
        category: '回禮',
      }),
      draft({
        dedupe_key: 'comment:t12194:c',
        paid_date: day,
        amount: null,
        order_no: '12194',
        notes: `已支付部份金額 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        attachments: [receipt],
        clickup_task_id: 't12194',
        source: 'comment',
        link: 'https://app.clickup.com/t/t12194?comment=c',
      }),
      draft({
        dedupe_key: 'comment:t12194:addon',
        paid_date: '2026-11-03',
        amount: 200,
        order_no: '12194',
        notes: `加單金額：$200 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        clickup_task_id: 't12194',
        source: 'comment',
      }),
      draft({
        dedupe_key: 'comment:other:c',
        paid_date: day,
        amount: null,
        order_no: '12012',
        notes: `已支付部份金額 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        attachments: [receipt],
        clickup_task_id: 'other',
        source: 'comment',
      }),
      draft({
        dedupe_key: 'installment:other:1',
        paid_date: day,
        amount: 2000,
        order_no: '12012',
        notes: `已付部分 · 第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
        clickup_task_id: 'other',
        source: 'installment',
      }),
    ]);
    expect(plan.delete_keys).toEqual(['comment:t12194:c']);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0]).toMatchObject({
      dedupe_key: 'installment:t12194:1',
      amount: 2000,
      source: 'installment',
    });
    expect(plan.updates[0].notes).toContain('已支付部份金額');
    expect(plan.updates[0].notes).toContain('第一次付款');
    expect(plan.updates[0].notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(plan.updates[0].attachments).toEqual([receipt]);
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const TEST_USER_ID = 99941;

describe.skipIf(!hasDb)('syncPaymentLedger', () => {
  beforeEach(async () => {
    const db = (await import('./db')).default;
    await db.prepare('DELETE FROM users WHERE id = ?').run(TEST_USER_ID);
    await db.prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)').run(
      TEST_USER_ID,
      `ledger-${TEST_USER_ID}@example.com`,
      'hash',
      'Ledger Test',
    );
  });

  it('persists a batch once and updates the installment in place', async () => {
    const { syncPaymentLedger, listPaymentLedger } = await import('./payment-ledger-server');
    const current = {
      ...shirley,
      date_updated: '1',
    };
    let commentCalls = 0;
    const client = {
      async listPage(page: number, opts?: { date_updated_gt?: string }) {
        if (opts?.date_updated_gt) return { tasks: [], hasMore: false };
        if (page > 0) return { tasks: [], hasMore: false };
        return { tasks: [current], hasMore: false };
      },
      async comments() {
        commentCalls += 1;
        return [fullPaymentComment];
      },
    };

    const first = await syncPaymentLedger(TEST_USER_ID, client);
    expect(first.comment_fetches).toBe(1);
    expect(first.errors).toEqual([]);
    const afterFirst = await listPaymentLedger(TEST_USER_ID);
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].amount).toBe(6288.5);
    expect(afterFirst[0].order_no).toBe('12104');
    expect(afterFirst[0].category).toBe('回禮');
    expect(afterFirst[0].payment_method).toBeNull();

    const { updatePaymentLedgerCategory, updatePaymentLedgerMethod } = await import('./payment-ledger-server');
    const edited = await updatePaymentLedgerCategory(TEST_USER_ID, afterFirst[0].id, '燕窩');
    expect(edited?.category).toBe('燕窩');
    const method = await updatePaymentLedgerMethod(TEST_USER_ID, afterFirst[0].id, '支票');
    expect(method?.payment_method).toBe('支票');

    const second = await syncPaymentLedger(TEST_USER_ID, client);
    expect(second.comment_fetches).toBe(0);
    expect(commentCalls).toBe(1);
    expect(await listPaymentLedger(TEST_USER_ID)).toHaveLength(1);

    current.date_updated = '2';
    current.custom_fields = (current.custom_fields || []).map((field) =>
      field.name === '第一次Payment ($)' ? { ...field, value: '7000' } : field,
    );
    const third = await syncPaymentLedger(TEST_USER_ID, client);
    expect(third.comment_fetches).toBe(1);
    const afterThird = await listPaymentLedger(TEST_USER_ID);
    expect(afterThird).toHaveLength(1);
    expect(afterThird[0].amount).toBe(7000);
    expect(afterThird[0].order_no).toBe('12104');
    expect(afterThird[0].category).toBe('燕窩');
    expect(afterThird[0].payment_method).toBe('支票');
  });

  it('does not remember a task or advance the watermark when comment fetch fails', async () => {
    const db = (await import('./db')).default;
    const { syncPaymentLedger } = await import('./payment-ledger-server');
    const taskRow = {
      ...shirley,
      id: 'comment-fail-task',
      date_updated: '1',
    };
    let commentsFail = true;
    let fetches = 0;
    const client = {
      async listPage(page: number, opts?: { date_updated_gt?: string }) {
        if (opts?.date_updated_gt) return { tasks: [], hasMore: false };
        if (page > 0) return { tasks: [], hasMore: false };
        return { tasks: [taskRow], hasMore: false };
      },
      async comments() {
        fetches += 1;
        if (commentsFail) throw new Error('comments down');
        return [fullPaymentComment];
      },
    };

    const first = await syncPaymentLedger(TEST_USER_ID, client);
    expect(first.errors.join(' ')).toContain('comments down');
    const remembered = await db
      .prepare('SELECT comments_checked_at FROM payment_ledger_tasks WHERE user_id = ? AND task_id = ?')
      .get(TEST_USER_ID, taskRow.id);
    expect(remembered).toBeUndefined();
    const watermark = await db
      .prepare(
        `SELECT last_synced_at FROM integration_sync_state
         WHERE user_id = ? AND provider = 'clickup' AND store_key = 'payment_ledger_watermark'`,
      )
      .get(TEST_USER_ID);
    expect(watermark).toBeUndefined();

    commentsFail = false;
    const second = await syncPaymentLedger(TEST_USER_ID, client);
    expect(second.errors).toEqual([]);
    expect(fetches).toBe(2);
    const rows = await db
      .prepare('SELECT COUNT(*)::int AS n FROM payment_ledger WHERE user_id = ? AND clickup_task_id = ?')
      .get(TEST_USER_ID, taskRow.id) as { n: number };
    expect(Number(rows.n)).toBeGreaterThan(0);
    const again = await syncPaymentLedger(TEST_USER_ID, client);
    expect(again.comment_fetches).toBe(0);
    const still = await db
      .prepare('SELECT COUNT(*)::int AS n FROM payment_ledger WHERE user_id = ? AND clickup_task_id = ?')
      .get(TEST_USER_ID, taskRow.id) as { n: number };
    expect(Number(still.n)).toBe(Number(rows.n));
  });
});

const REPAIR_USER_ID = 99942;

describe.skipIf(!hasDb)('repairOrder12212SameDayFold', () => {
  beforeEach(async () => {
    const db = (await import('./db')).default;
    const { ORDER_12212_SAME_DAY_FOLD_MIGRATION } = await import('./payment-ledger-server');
    await db.prepare('DELETE FROM payment_ledger WHERE user_id = ?').run(REPAIR_USER_ID);
    await db.prepare('DELETE FROM users WHERE id = ?').run(REPAIR_USER_ID);
    await db.prepare('DELETE FROM app_migrations WHERE key = ?').run(ORDER_12212_SAME_DAY_FOLD_MIGRATION);
    await db.prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)').run(
      REPAIR_USER_ID,
      `ledger-${REPAIR_USER_ID}@example.com`,
      'hash',
      'Ledger Repair',
    );
  });

  it('folds the stored order 12212 pair once and leaves a different order alone', async () => {
    const db = (await import('./db')).default;
    const { repairOrder12212SameDayFoldOnce, listPaymentLedger } = await import('./payment-ledger-server');
    const insert = db.prepare(
      `INSERT INTO payment_ledger (
         user_id, dedupe_key, paid_date, amount, order_no, notes, link, attachments_json,
         clickup_task_id, source, category
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    await insert.run(
      REPAIR_USER_ID,
      'installment:t12212:1',
      '2026-11-02',
      7866,
      '12212',
      `Full Paid · 第一次付款 · 100% full payment · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'https://app.clickup.com/t/t12212',
      '[]',
      't12212',
      'installment',
      '燕窩',
    );
    await insert.run(
      REPAIR_USER_ID,
      'comment:t12212:c',
      '2026-11-02',
      null,
      '12212',
      `1st payment 7866, 02-11-2026 ; [100% payment] · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'https://app.clickup.com/t/t12212?comment=c',
      JSON.stringify([{ name: 'receipt.png', url: 'https://cdn.example/12212.png' }]),
      't12212',
      'comment',
      '回禮',
    );
    await insert.run(
      REPAIR_USER_ID,
      'installment:other:1',
      '2026-11-02',
      7866,
      '12012',
      `第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'https://app.clickup.com/t/other',
      '[]',
      'other',
      'installment',
      '回禮',
    );
    await insert.run(
      REPAIR_USER_ID,
      'comment:other:c',
      '2026-11-02',
      null,
      '12012',
      `1st payment 7866 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'https://app.clickup.com/t/other?comment=c',
      JSON.stringify([{ name: 'other.png', url: 'https://cdn.example/other.png' }]),
      'other',
      'comment',
      '回禮',
    );

    const first = await repairOrder12212SameDayFoldOnce();
    expect(first).toEqual({ merged: 1, applied: true });
    const rows = await listPaymentLedger(REPAIR_USER_ID);
    const order12212 = rows.filter((row) => row.order_no === '12212');
    const order12012 = rows.filter((row) => row.order_no === '12012');
    expect(order12212).toHaveLength(1);
    expect(order12212[0]).toMatchObject({
      amount: 7866,
      source: 'installment',
      category: '燕窩',
      link: 'https://app.clickup.com/t/t12212',
    });
    expect(order12212[0].notes).toContain('1st payment 7866');
    expect(order12212[0].notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(order12212[0].attachments.map((item) => item.url)).toEqual(['https://cdn.example/12212.png']);
    expect(order12012).toHaveLength(2);
    expect(order12012.every((row) => (row.notes || '').includes(SAME_DAY_UNCERTAIN_NOTE))).toBe(true);

    const second = await repairOrder12212SameDayFoldOnce();
    expect(second).toEqual({ merged: 0, applied: false });
    expect((await listPaymentLedger(REPAIR_USER_ID)).filter((row) => row.order_no === '12212')).toHaveLength(1);
  });
});

const REPAIR_12194_USER_ID = 99943;

describe.skipIf(!hasDb)('repairOrder12194SameDayFold', () => {
  beforeEach(async () => {
    const db = (await import('./db')).default;
    const { ORDER_12194_SAME_DAY_FOLD_MIGRATION } = await import('./payment-ledger-server');
    await db.prepare('DELETE FROM payment_ledger WHERE user_id = ?').run(REPAIR_12194_USER_ID);
    await db.prepare('DELETE FROM users WHERE id = ?').run(REPAIR_12194_USER_ID);
    await db.prepare('DELETE FROM app_migrations WHERE key = ?').run(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
    await db.prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)').run(
      REPAIR_12194_USER_ID,
      `ledger-${REPAIR_12194_USER_ID}@example.com`,
      'hash',
      'Ledger 12194',
    );
  });

  async function insertRow(
    dedupe: string,
    amount: number | null,
    orderNo: string,
    notes: string,
    source: 'installment' | 'comment',
    attachments = '[]',
    taskId = 't12194',
  ) {
    const db = (await import('./db')).default;
    await db
      .prepare(
        `INSERT INTO payment_ledger (
           user_id, dedupe_key, paid_date, amount, order_no, notes, link, attachments_json,
           clickup_task_id, source, category
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        REPAIR_12194_USER_ID,
        dedupe,
        '2026-11-02',
        amount,
        orderNo,
        notes,
        'https://app.clickup.com/t/t12194',
        attachments,
        taskId,
        source,
        '回禮',
      );
  }

  it('folds the stored order 12194 pair once and leaves a different order alone', async () => {
    const db = (await import('./db')).default;
    const { repairOrder12194SameDayFoldOnce, listPaymentLedger, ORDER_12194_SAME_DAY_FOLD_MIGRATION } =
      await import('./payment-ledger-server');
    await insertRow(
      'installment:t12194:1',
      2000,
      '12194',
      `已付部分 · 第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'installment',
    );
    await insertRow(
      'comment:t12194:c',
      null,
      '12194',
      `已支付部份金額 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'comment',
      JSON.stringify([{ name: 'receipt.png', url: 'https://cdn.example/12194.png' }]),
    );
    await insertRow(
      'installment:other:1',
      2000,
      '12012',
      `已付部分 · 第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'installment',
      '[]',
      'other',
    );
    await insertRow(
      'comment:other:c',
      null,
      '12012',
      `已支付部份金額 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'comment',
      JSON.stringify([{ name: 'other.png', url: 'https://cdn.example/other.png' }]),
      'other',
    );

    const first = await repairOrder12194SameDayFoldOnce();
    expect(first).toEqual({ merged: 1, applied: true });
    const rows = await listPaymentLedger(REPAIR_12194_USER_ID);
    const order12194 = rows.filter((row) => row.order_no === '12194');
    const order12012 = rows.filter((row) => row.order_no === '12012');
    expect(order12194).toHaveLength(1);
    expect(order12194[0]).toMatchObject({ amount: 2000, source: 'installment' });
    expect(order12194[0].notes).toContain('已支付部份金額');
    expect(order12194[0].notes).toContain('第一次付款');
    expect(order12194[0].notes).not.toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(order12194[0].attachments.map((item) => item.url)).toEqual(['https://cdn.example/12194.png']);
    expect(order12012).toHaveLength(2);
    expect(order12012.every((row) => (row.notes || '').includes(SAME_DAY_UNCERTAIN_NOTE))).toBe(true);
    const key = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
    expect(key).toBeTruthy();

    const second = await repairOrder12194SameDayFoldOnce();
    expect(second).toEqual({ merged: 0, applied: false });
  });

  it('does not record the migration while an uncertain 12194 comment is still stored', async () => {
    const db = (await import('./db')).default;
    const { repairOrder12194SameDayFoldOnce, listPaymentLedger, ORDER_12194_SAME_DAY_FOLD_MIGRATION } =
      await import('./payment-ledger-server');
    await insertRow(
      'installment:t12194:1',
      2000,
      '12194',
      `已付部分 · 第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'installment',
    );
    await insertRow(
      'comment:t12194:vague',
      null,
      '12194',
      `銀行轉帳 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'comment',
      JSON.stringify([{ name: 'image.png', url: 'https://cdn.example/bank.png' }]),
    );

    const first = await repairOrder12194SameDayFoldOnce();
    expect(first).toEqual({ merged: 0, applied: false });
    const key = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
    expect(key).toBeFalsy();
    const rows = await listPaymentLedger(REPAIR_12194_USER_ID);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => (row.notes || '').includes(SAME_DAY_UNCERTAIN_NOTE))).toBe(true);

    const second = await repairOrder12194SameDayFoldOnce();
    expect(second).toEqual({ merged: 0, applied: false });
    const keyAfter = await db
      .prepare('SELECT key FROM app_migrations WHERE key = ?')
      .get(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
    expect(keyAfter).toBeFalsy();
  });

  it('records the migration after a merge even if another uncertain 12194 comment remains', async () => {
    const db = (await import('./db')).default;
    const { repairOrder12194SameDayFoldOnce, listPaymentLedger, ORDER_12194_SAME_DAY_FOLD_MIGRATION } =
      await import('./payment-ledger-server');
    await insertRow(
      'installment:t12194:1',
      2000,
      '12194',
      `已付部分 · 第一次付款 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'installment',
    );
    await insertRow(
      'comment:t12194:c',
      null,
      '12194',
      `已支付部份金額 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'comment',
      JSON.stringify([{ name: 'receipt.png', url: 'https://cdn.example/12194.png' }]),
    );
    await insertRow(
      'comment:t12194:vague',
      null,
      '12194',
      `銀行轉帳 · ${SAME_DAY_UNCERTAIN_NOTE}`,
      'comment',
      JSON.stringify([{ name: 'image.png', url: 'https://cdn.example/bank.png' }]),
    );

    const first = await repairOrder12194SameDayFoldOnce();
    expect(first).toEqual({ merged: 1, applied: true });
    const rows = await listPaymentLedger(REPAIR_12194_USER_ID);
    const vague = rows.find((row) => row.notes?.includes('銀行轉帳'));
    expect(vague?.notes).toContain(SAME_DAY_UNCERTAIN_NOTE);
    expect(rows.find((row) => row.dedupe_key === 'comment:t12194:c')).toBeUndefined();
    const key = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
    expect(key).toBeTruthy();
  });

  it('records the migration when no uncertain 12194 comment remains', async () => {
    const db = (await import('./db')).default;
    const { repairOrder12194SameDayFoldOnce, ORDER_12194_SAME_DAY_FOLD_MIGRATION } = await import(
      './payment-ledger-server'
    );
    const first = await repairOrder12194SameDayFoldOnce();
    expect(first).toEqual({ merged: 0, applied: true });
    const key = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
    expect(key).toBeTruthy();
  });
});
