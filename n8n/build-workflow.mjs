/*
 * Generates smart-workflow-db-server.workflow.json from the backend schema.
 * Run after a schema change:  node n8n/build-workflow.mjs
 */
import fs from 'fs';
import { createRequire } from 'module';
import { runMigrations } from '../backend/src/config/schema.js';
import { TABLES, columnsOf } from '../backend/src/config/rowSync.js';

const initSqlJs = createRequire(new URL('../backend/package.json', import.meta.url))('sql.js');
const db = new (await initSqlJs()).Database();
runMigrations(db);

const BACKEND_URL = 'https://smartworkflow-seven.vercel.app';
const MAX_DELETES = 50;
const LEDGER = 'sw_sync_ledger';
const credentials = { httpHeaderAuth: { id: '3B4XAWV6pAkkSTVo', name: 'Smart Workflow Secret Header' } };

const names = Object.keys(TABLES);
// n8n reserves the column name `id`, so every table is keyed by `row_id`.
const schema = Object.fromEntries(
  names.map((t) => [
    t,
    [
      { name: 'row_id', type: 'string' },
      ...columnsOf(db, t)
        .filter((c) => c.name !== 'id')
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

const webhook = (name, position, httpMethod, path) =>
  add(
    name,
    'webhook',
    2,
    position,
    { authentication: 'headerAuth', httpMethod, path, responseMode: 'responseNode', options: {} },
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

// --- 1. Backend -> n8n: one row per request ---------------------------------
note('Note: Row in', [0, 0], 900, '### Backend → n8n\n`POST /webhook/sw-db/row` `{ table, action, id, data }`');
const BODY = "$('Webhook: POST row').first().json.body";
webhook('Webhook: POST row', [0, 1400], 'POST', 'sw-db/row');
condition(
  'Valid event?',
  [220, 1400],
  `={{ ${JSON.stringify(names)}.includes($json.body?.table) && Boolean($json.body.id) && (['delete'].includes($json.body.action) || Boolean($json.body.data)) }}`
);
condition('Is delete?', [440, 1300], '={{ $json.body.action === "delete" }}');
byTable('Delete: by table', [660, 700], '$json.body.table');
byTable('Upsert: by table', [660, 2100], '$json.body.table');
respond('Respond 200 (Row)', [1320, 1400], 200, '={{ { success: true } }}');
respond('Respond 400', [440, 1600], 400, "={{ { success: false, message: 'Expected { table, action, id, data }' } }}");
link('Webhook: POST row', 'Valid event?');
link('Valid event?', 'Is delete?', 0);
link('Valid event?', 'Respond 400', 1);
link('Is delete?', 'Delete: by table', 0);
link('Is delete?', 'Upsert: by table', 1);

dataTable('Ledger: forget', [1100, 700], LEDGER, 'deleteRows', {
  ...where([['tbl', `={{ ${BODY}.table }}`], ['row_id', `={{ String(${BODY}.id) }}`]]),
  options: {}
}, { executeOnce: true });
dataTable('Ledger: remember', [1100, 2100], LEDGER, 'upsert', {
  ...where([['tbl', `={{ ${BODY}.table }}`], ['row_id', `={{ String(${BODY}.id) }}`]]),
  columns: mapping(ledgerSchema, {
    tbl: `={{ ${BODY}.table }}`,
    row_id: `={{ String(${BODY}.id) }}`,
    hash: `={{ ${canon(`(${JSON.stringify(COLS)})[${BODY}.table]`, '$json')} }}`
  }),
  options: {}
});
link('Ledger: forget', 'Respond 200 (Row)');
link('Ledger: remember', 'Respond 200 (Row)');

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

// --- 2. Read all tables (poll + backend cold start) -------------------------
note('Note: Read', [0, 3700], 900, '### n8n → Backend (every minute) and `GET /webhook/sw-db/rows`\nBoth read all tables. The ledger is read first so a row being written is never mistaken for a deleted one.');
add('Every minute', 'scheduleTrigger', 1.2, [0, 3900], { rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] } });
webhook('Webhook: GET all rows', [0, 4100], 'GET', 'sw-db/rows');
previous = null;
[LEDGER, ...names.map((t) => `sw_${t}`)].forEach((tableName, i) => {
  const node = dataTable(`Read ${tableName}`, [220 * (i + 1), 4000], tableName, 'get', { returnAll: true }, { executeOnce: true });
  if (previous) link(previous, node);
  else {
    link('Every minute', node);
    link('Webhook: GET all rows', node);
  }
  previous = node;
});

condition('Cold start request?', [0, 4400], "={{ $('Webhook: GET all rows').isExecuted }}");
link(previous, 'Cold start request?');

const readRows = "const rowsOf = (name) => $(`Read ${name}`).all().map((i) => i.json).filter((r) => r.id);";
add('Collect tables', 'code', 2, [220, 4300], {
  jsCode: `${readRows}
const tables = {};
for (const table of ${JSON.stringify(names)}) tables[table] = rowsOf(\`sw_\${table}\`);
return [{ json: { success: true, tables } }];`
});
respond('Respond 200 (All rows)', [440, 4300], 200, '={{ $json }}');
link('Cold start request?', 'Collect tables', 0);
link('Collect tables', 'Respond 200 (All rows)');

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
link('Cold start request?', 'Plan changes', 1);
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

const workflow = {
  name: 'Smart Workflow — Database Server (Row Sync)',
  nodes,
  connections,
  // The poll runs every minute: keep only failed executions.
  settings: { executionOrder: 'v1', timezone: 'Asia/Dhaka', saveDataSuccessExecution: 'none' }
};
fs.writeFileSync(new URL('./smart-workflow-db-server.workflow.json', import.meta.url), `${JSON.stringify(workflow, null, 2)}\n`);
console.log(`Wrote ${nodes.length} nodes for ${names.length} tables.`);
