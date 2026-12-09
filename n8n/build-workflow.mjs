/*
 * Generates smart-workflow-db-server.workflow.json from the backend schema.
 * Run after a schema change:  node n8n/build-workflow.mjs
 */
import fs from 'fs';
import { createRequire } from 'module';
import { runMigrations } from '../backend/src/config/schema.js';
import { TABLES, isPrivateColumn } from '../backend/src/config/syncTables.js';

// Build an empty database from the migrations to read every table's columns.
const { createClient } = createRequire(new URL('../backend/package.json', import.meta.url))('@libsql/client');
const db = createClient({ url: ':memory:' });
await runMigrations(db);
const columnsOf = async (t) =>
  // Generated columns are included: n8n shows them, the backend ignores them on the way in.
  (await db.execute(`PRAGMA table_xinfo(${t})`)).rows.map((c) => ({ name: c.name, type: String(c.type).toUpperCase() }));
const columnsByTable = Object.fromEntries(await Promise.all(Object.keys(TABLES).map(async (t) => [t, await columnsOf(t)])));

const BACKEND_URL = 'https://smartworkflow-seven.vercel.app';
const MAX_DELETES = 50;
const POLL_SECONDS = 15;
const PULL_SECONDS = 30;
const PULL_LIMIT = 20;
const MAIL_SECONDS = 60;
const LEDGER = 'sw_sync_ledger';
const credentials = { httpHeaderAuth: { id: '3B4XAWV6pAkkSTVo', name: 'Smart Workflow Secret Header' } };

const names = Object.keys(TABLES);
// n8n reserves the column name `id`, so every table is keyed by `row_id`.
const schema = Object.fromEntries(
  names.map((t) => [
    t,
    [
      { name: 'row_id', type: 'string' },
      ...columnsByTable[t]
        // Private columns (password hash, role) never exist in n8n.
        .filter((c) => c.name !== 'id' && !isPrivateColumn(t, c.name))
        .map((c) => ({ name: c.name, type: /INT|REAL/.test(c.type) ? 'number' : 'string' }))
    ]
  ])
);
const COLS = Object.fromEntries(names.map((t) => [t, schema[t].map((c) => c.name)]));
const ledgerSchema = ['tbl', 'row_id', 'hash'].map((name) => ({ name, type: 'string' }));

/** Canonical text of a stored row; the poll compares it to find edits made inside n8n. */
const canon = (cols, row) => `JSON.stringify(${cols}.map((k) => ${row}[k] === null || ${row}[k] === undefined ? '' : String(${row}[k])))`;

const nodes = [];
const connections = {};

const add = (name, type, typeVersion, position, parameters, extra = {}) => {
  nodes.push({ id: `sw-${nodes.length + 1}`, name, type: `n8n-nodes-base.${type}`, typeVersion, position, parameters, ...extra });
  return name;
};

const link = (from, to, output = 0) => {
  const main = ((connections[from] ||= { main: [] }).main);
  while (main.length <= output) main.push([]);
  main[output].push({ node: to, type: 'main', index: 0 });
};

const table = (value) => ({ __rl: true, mode: 'name', value });
const where = (pairs) => ({
  matchType: 'allConditions',
  filters: { conditions: pairs.map(([keyName, keyValue]) => ({ keyName, condition: 'eq', keyValue })) }
});
const mapping = (columns, value) => ({
  mappingMode: 'defineBelow',
  value,
  matchingColumns: [],
  schema: columns.map(({ name, type }) => ({
    id: name,
    displayName: name,
    type,
    required: false,
    defaultMatch: false,
    display: true,
    readOnly: false,
    removed: false
  }))
});

const dataTable = (name, position, tableName, operation, parameters, extra = {}) =>
  add(
    name,
    'dataTable',
    1.1,
    position,
    { resource: 'row', operation, dataTableId: table(tableName), ...parameters },
    { alwaysOutputData: true, ...extra }
  );

const condition = (name, position, expression) =>
  add(name, 'if', 2.2, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
      conditions: [{ id: name, leftValue: expression, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
      combinator: 'and'
    },
    options: {}
  });

const byTable = (name, position, expression) =>
  add(name, 'switch', 3.2, position, {
    mode: 'expression',
    numberOutputs: names.length,
    output: `={{ ${JSON.stringify(names)}.indexOf(${expression}) }}`
  });

const respond = (name, position, code, body) =>
  add(name, 'respondToWebhook', 1.1, position, { respondWith: 'json', responseBody: body, options: { responseCode: code } });

// 'lastNode' answers only after every write has finished, so a failed write
// fails the request and the backend keeps the batch in its outbox for a retry.
const webhook = (name, position, httpMethod, path, responseMode = 'responseNode') =>
  add(
    name,
    'webhook',
    2,
    position,
    { authentication: 'headerAuth', httpMethod, path, responseMode, ...(responseMode === 'lastNode' ? { responseData: 'firstEntryJson' } : {}), options: {} },
    { webhookId: `swdb-${httpMethod.toLowerCase()}-${path.split('/').pop()}`, credentials }
  );

const note = (name, position, width, content) => add(name, 'stickyNote', 1, position, { content, width, height: 120, color: 5 });
const gap = 140;

// --- 0. One-click table setup ----------------------------------------------
note('Note: Setup', [0, -420], 900, '### Setup (run once)\nClick **Execute workflow** on this trigger. Creates every `sw_*` Data Table; existing ones are kept.');
let previous = add('Setup: create tables', 'manualTrigger', 1, [0, -240], {});
[...names.map((t) => [`sw_${t}`, schema[t]]), [LEDGER, ledgerSchema]].forEach(([tableName, columns], i) => {
  const node = add(
    `Create ${tableName}`,
    'dataTable',
    1.1,
    [220 * (i + 1), -240],
    { resource: 'table', operation: 'create', tableName, columns: { column: columns }, options: { createIfNotExists: true } },
    { executeOnce: true }
  );
  link(previous, node);
  previous = node;
});

// --- 1. Backend -> n8n: a batch of rows per request ------------------------
note('Note: Row in', [0, 0], 900, '### Backend → n8n\n`POST /webhook/sw-db/row` `{ events: [{ table, action, id, data }] }` from the backend outbox. Answers after all writes, so a failure is retried by the backend.');
const BODY = "$('Split events').item.json";
webhook('Webhook: POST row', [0, 1400], 'POST', 'sw-db/row', 'lastNode');
add('Split events', 'code', 2, [220, 1400], {
  jsCode: `const TABLES = ${JSON.stringify(names)};
// Pushed: { body: { events } } from the webhook. Pulled: { data: { ids, events } } from the backend.
const input = $input.first().json;
const body = input.body || input.data || {};
const events = Array.isArray(body.events) ? body.events : [body];
const bad = events.find((e) => !TABLES.includes(e?.table) || !e.id || !['create', 'update', 'delete'].includes(e.action) || (e.action !== 'delete' && !e.data));
if (bad) throw new Error('Expected { events: [{ table, action, id, data }] }, got ' + JSON.stringify(bad).slice(0, 200));
return events.map((json) => ({ json, pairedItem: 0 }));`
});
condition('Is delete?', [440, 1400], '={{ $json.action === "delete" }}');
byTable('Delete: by table', [660, 700], '$json.table');
byTable('Upsert: by table', [660, 2100], '$json.table');
link('Webhook: POST row', 'Split events');
link('Split events', 'Is delete?');
link('Is delete?', 'Delete: by table', 0);
link('Is delete?', 'Upsert: by table', 1);

dataTable('Ledger: forget', [1100, 700], LEDGER, 'deleteRows', {
  ...where([['tbl', `={{ ${BODY}.table }}`], ['row_id', `={{ String(${BODY}.id) }}`]]),
  options: {}
});
dataTable('Ledger: remember', [1100, 2100], LEDGER, 'upsert', {
  ...where([['tbl', `={{ ${BODY}.table }}`], ['row_id', `={{ String(${BODY}.id) }}`]]),
  columns: mapping(ledgerSchema, {
    tbl: `={{ ${BODY}.table }}`,
    row_id: `={{ String(${BODY}.id) }}`,
    hash: `={{ ${canon(`(${JSON.stringify(COLS)})[${BODY}.table]`, '$json')} }}`
  }),
  options: {}
});

// --- 1b. Backend -> n8n by pull (the backend cannot always reach n8n) -------
note('Note: Pull', [0, 1000], 900, `### Backend → n8n (pull, every ${PULL_SECONDS} s)\nReads up to ${PULL_LIMIT} outbox entries, writes them through the same nodes as the webhook, then acks their ids. The ack branch sits lower, so it runs only after every write succeeded; a failure leaves the batch to be pulled again.`);
add(`Pull: every ${PULL_SECONDS} seconds`, 'scheduleTrigger', 1.2, [-660, 1400], { rule: { interval: [{ field: 'seconds', secondsInterval: PULL_SECONDS }] } });
add(
  'Pull: fetch outbox batch',
  'httpRequest',
  4.2,
  [-440, 1400],
  { method: 'GET', url: `${BACKEND_URL}/api/n8n/sync/pull?limit=${PULL_LIMIT}`, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: { timeout: 20000 } },
  { credentials }
);
condition('Pull: anything new?', [-220, 1400], '={{ ($json.data?.ids ?? []).length > 0 }}');
add(
  'Pull: ack stored ids',
  'httpRequest',
  4.2,
  [220, 1700],
  {
    method: 'POST',
    url: `${BACKEND_URL}/api/n8n/sync/ack`,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: "={{ JSON.stringify({ ids: $('Pull: fetch outbox batch').first().json.data.ids }) }}",
    options: { timeout: 20000 }
  },
  { credentials, executeOnce: true }
);
link(`Pull: every ${PULL_SECONDS} seconds`, 'Pull: fetch outbox batch');
link('Pull: fetch outbox batch', 'Pull: anything new?');
// Order matters: n8n (v1) runs the upper branch to the end before the lower one.
link('Pull: anything new?', 'Split events', 0);
link('Pull: anything new?', 'Pull: ack stored ids', 0);

const values = (t, source, rowId) =>
  Object.fromEntries(COLS[t].map((c) => [c, c === 'row_id' ? `={{ String(${rowId}) }}` : `={{ ${source}.${c} }}`]));

names.forEach((t, i) => {
  dataTable(`Delete sw_${t}`, [880, i * gap - 560], `sw_${t}`, 'deleteRows', {
    ...where([['row_id', `={{ String(${BODY}.id) }}`]]),
    options: {}
  });
  dataTable(`Upsert sw_${t}`, [880, 2100 + (i - 9) * gap], `sw_${t}`, 'upsert', {
    ...where([['row_id', `={{ String(${BODY}.id) }}`]]),
    columns: mapping(schema[t], values(t, `${BODY}.data`, `${BODY}.id`)),
    options: {}
  });
  link('Delete: by table', `Delete sw_${t}`, i);
  link(`Delete sw_${t}`, 'Ledger: forget');
  link('Upsert: by table', `Upsert sw_${t}`, i);
  link(`Upsert sw_${t}`, 'Ledger: remember');
});

// --- 2. Read all tables (poll) --------------------------------------------
note('Note: Read', [0, 3700], 900, `### n8n → Backend (every ${POLL_SECONDS} s)\nReads the ledger first so a row being written is never mistaken for a deleted one.`);
add(`Every ${POLL_SECONDS} seconds`, 'scheduleTrigger', 1.2, [0, 3900], { rule: { interval: [{ field: 'seconds', secondsInterval: POLL_SECONDS }] } });
previous = null;
[LEDGER, ...names.map((t) => `sw_${t}`)].forEach((tableName, i) => {
  const node = dataTable(`Read ${tableName}`, [220 * (i + 1), 4000], tableName, 'get', { returnAll: true }, { executeOnce: true });
  link(previous || `Every ${POLL_SECONDS} seconds`, node);
  previous = node;
});
const readRows = "const rowsOf = (name) => $(`Read ${name}`).all().map((i) => i.json).filter((r) => r.id);";

// --- 3. Find edits made inside n8n and send them to the backend -------------
add('Plan changes', 'code', 2, [220, 4600], {
  jsCode: `${readRows}
const COLS = ${JSON.stringify(COLS)};
const ledger = new Map(rowsOf('${LEDGER}').map((r) => [\`\${r.tbl}|\${r.row_id}\`, r]));
const upserts = [];
const deletes = [];
for (const [table, cols] of Object.entries(COLS)) {
  const seen = new Set();
  for (const row of rowsOf(\`sw_\${table}\`)) {
    const id = row.row_id || null;
    if (id) seen.add(id);
    const known = id ? ledger.get(\`\${table}|\${id}\`) : null;
    if (known && known.hash === ${canon('cols', 'row')}) continue;
    const data = Object.fromEntries(cols.filter((c) => c !== 'row_id').map((c) => [c, row[c]]));
    upserts.push({ table, action: known ? 'update' : 'create', id, data, n8nRowId: row.id });
  }
  const gone = [...ledger.values()].filter((r) => r.tbl === table && !seen.has(r.row_id));
  // Guard against an emptied or re-created table wiping SQLite.
  if (gone.length > ${MAX_DELETES}) {
    throw new Error(\`\${gone.length} rows vanished from sw_\${table}. Run "npm run n8n:push" to restore them, or delete their ${LEDGER} entries.\`);
  }
  deletes.unshift(...gone.map((r) => ({ table, action: 'delete', id: r.row_id, data: null })));
}
return [...upserts, ...deletes].map((json) => ({ json }));`
});
add('Config: Backend URL', 'set', 3.4, [440, 4600], {
  assignments: { assignments: [{ id: 'backendUrl', name: 'backendUrl', value: BACKEND_URL, type: 'string' }] },
  includeOtherFields: true,
  options: {}
});
add(
  'Send row to backend',
  'httpRequest',
  4.2,
  [660, 4600],
  {
    method: 'POST',
    url: "={{ $json.backendUrl.replace(/\\/+$/, '') + '/api/n8n/sync-row' }}",
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify({ table: $json.table, action: $json.action, id: $json.id, data: $json.data }) }}',
    options: { batching: { batch: { batchSize: 1, batchInterval: 50 } }, response: { response: { neverError: true } } }
  },
  { credentials }
);
// Refused rows stay out of the ledger, so they are retried on the next poll.
condition('Accepted?', [880, 4600], '={{ $json.success === true }}');
condition('Was delete?', [1100, 4600], '={{ $json.data.action === "delete" }}');
byTable('Write back: by table', [1320, 4900], '$json.data.table');
add('Rejected by backend', 'noOp', 1, [1100, 4800], {});
link(previous, 'Plan changes');
link('Plan changes', 'Config: Backend URL');
link('Config: Backend URL', 'Send row to backend');
link('Send row to backend', 'Accepted?');
link('Accepted?', 'Was delete?', 0);
link('Accepted?', 'Rejected by backend', 1);

const SENT = "$('Send row to backend').item.json.data";
dataTable('Poll ledger: forget', [1320, 4500], LEDGER, 'deleteRows', {
  ...where([['tbl', '={{ $json.data.table }}'], ['row_id', '={{ $json.data.id }}']]),
  options: {}
});
dataTable('Poll ledger: remember', [1760, 4900], LEDGER, 'upsert', {
  ...where([['tbl', `={{ ${SENT}.table }}`], ['row_id', `={{ ${SENT}.id }}`]]),
  columns: mapping(ledgerSchema, {
    tbl: `={{ ${SENT}.table }}`,
    row_id: `={{ ${SENT}.id }}`,
    hash: `={{ ${canon(`(${JSON.stringify(COLS)})[${SENT}.table]`, '$json')} }}`
  }),
  options: {}
});
link('Was delete?', 'Poll ledger: forget', 0);
link('Was delete?', 'Write back: by table', 1);

names.forEach((t, i) => {
  // Stores the new row_id and any defaults SQLite filled in.
  dataTable(`Write back sw_${t}`, [1540, 4900 + (i - 9) * gap], `sw_${t}`, 'update', {
    ...where([['id', "={{ $('Plan changes').item.json.n8nRowId }}"]]),
    columns: mapping(schema[t], values(t, '$json.data.data', '$json.data.id')),
    options: {}
  });
  link('Write back: by table', `Write back sw_${t}`, i);
  link(`Write back sw_${t}`, 'Poll ledger: remember');
});

// --- 4. E-mail safety net -------------------------------------------------
// Mail normally leaves right after the request that queued it; this catches retries
// and anything a request ran out of time for (Vercel has no background timer).
note('Note: E-mail', [0, 5600], 900, `### E-mail outbox (every ${MAIL_SECONDS} s)\nAsks the backend to send due e-mails: retries and anything a request could not finish.`);
add(`E-mail: every ${MAIL_SECONDS} seconds`, 'scheduleTrigger', 1.2, [0, 5800], { rule: { interval: [{ field: 'seconds', secondsInterval: MAIL_SECONDS }] } });
add(
  'E-mail: flush outbox',
  'httpRequest',
  4.2,
  [220, 5800],
  { method: 'POST', url: `${BACKEND_URL}/api/n8n/email/flush`, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: { timeout: 30000 } },
  { credentials }
);
link(`E-mail: every ${MAIL_SECONDS} seconds`, 'E-mail: flush outbox');

const workflow = {
  name: 'Smart Workflow — Database Server (Row Sync)',
  nodes,
  connections,
  // The poll runs every few seconds: keep only failed executions.
  settings: { executionOrder: 'v1', timezone: 'Asia/Dhaka', saveDataSuccessExecution: 'none' }
};
fs.writeFileSync(new URL('./smart-workflow-db-server.workflow.json', import.meta.url), `${JSON.stringify(workflow, null, 2)}\n`);
console.log(`Wrote ${nodes.length} nodes for ${names.length} tables.`);
