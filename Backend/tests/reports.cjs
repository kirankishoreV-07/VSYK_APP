const assert = require('node:assert/strict');
const { test } = require('node:test');
const { receipt, ledger, collections, cycles, positions, periodRange, identity } = require('../dist/reports/statements');
const { renderPdf } = require('../dist/reports/pdf');
const fs = require('node:fs');
const now = new Date('2026-12-20T09:30:00Z');
const week = periodRange('week', now).title;
const member = {
  id: 'm0', customers: { full_name: 'Ananya Kumar', customer_id: 'DEMO-001', phone: '98765 43210' }, ticket_number: 7,
  participation_share: 1, chit_groups: { id:'g1', name:'Kovai Gold 12', duration_months: 12, monthly_installment: 1000000, accounting_type: 'accounted',
    value: 12000000, start_date: '2026-06-01', agr_number: 'DEMO-AGR-12', pso_number: 'DEMO-PSO-34' },
};
const members = ['Ananya Kumar','குமார்','R. Devi','Vijay Anand','Meera Raj','Arun Kumar'].map((full_name,i) =>
  ({ ...member, id:'m'+i, ticket_number:i+7, customers:{ full_name, customer_id:'DEMO-00'+(i+1) } }));
const entries = [250000, 600000, 920000, 870000, 895000, 1000000].map((amount,i) => ({
  id: 'DEMO-2612-018' + i, date: '2026-12-' + (19-i) + 'T08:35:00Z',
  amount, cycle:6, type:'installment', status:'completed', method:'Razorpay', member:members[i], external:'pay_DEMO2026120'+i,
}));
const single = [{...entries[0], member}, {...entries[1],member, amount:300000, method:'Cash',external:undefined},
  {...entries[2],member,type:'dividend',amount:100000,method:'Auction settlement',external:undefined}];
const auctions = Array.from({length:6},(_,i)=>({auction_number:i+1, final_due_amount:900000, dividend_amount:100000}));
const schedules = auctions.slice(0,5).map(a=>({month_number:a.auction_number, paid:true, amount:900000,paid_at:'2026-'+String(a.auction_number+5).padStart(2,'0')+'-15',due_date:'2026-'+String(a.auction_number+5).padStart(2,'0')+'-28'}));

test('receipt spelling uses Indian units and preserves paise',()=>{
  const {inWords} = require('../dist/reports/words');
  assert.equal(inWords(101),'One rupee and one paisa only');
  assert.equal(inWords(250000),'Two thousand five hundred rupees only');
  assert.equal(inWords(1234567890),'One crore twenty-three lakh forty-five thousand six hundred seventy-eight rupees and ninety paise only');
  assert.throws(()=>inWords(-5));
});
test('ink extraction excludes transparent space and pale paper', async()=>{
  const {inkMask} = require('../dist/reports/ink');
  const mark = await inkMask(fs.readFileSync('report-assets/wordmark.png'),165);
  assert.ok(mark.w < 1160 && mark.h < 78);
  assert.ok(mark.alpha.includes(0) && mark.alpha.includes(255));
});
test('IST boundaries, including new year',()=>{
  const d = new Date('2026-01-01T00:01:00+05:30');
  assert.equal(new Date(periodRange('lastMonth',d).start).toISOString(),'2025-11-30T18:30:00.000Z');
  assert.equal(periodRange('week',d).title, '29 Dec 2025 – 01 Jan 2026');
  assert.equal(periodRange('lastWeek',d).end,periodRange('week',d).start);
  assert.equal(periodRange('all',d).start,null);
});
test('only positive completed instalments produce receipts',()=>{
  for(const patch of [{amount:0},{status:'refunded'},{status:'failed'},{type:'prize'},{type:'dividend'}])
    assert.throws(()=>receipt({...entries[0],...patch}));
  assert.equal(receipt(entries[0]).amount,'₹2,500.00');
});
test('an older receipt keeps the balance it had on the day',()=>{
  const p = positions(member,single,schedules,auctions)[5];
  const first = receipt(single[1],p,0), second = receipt(single[0],p,300000);
  assert.deepEqual(first.facts.slice(-2).map(f=>f[1]),['₹3,000.00','₹6,000.00']);
  assert.deepEqual(second.facts.slice(-2).map(f=>f[1]),['₹5,500.00','₹3,500.00']);
  assert.equal(receipt({...single[0],amount:900000},p,0).facts.at(-1)[1],'Nil');
  assert.equal(receipt(single[0]).facts.length,0);
});
test('a missing signature still produces the document',async()=>{
  process.env.REPORT_SIGNATURE_BASE64 = 'bm90IGFuIGltYWdl';
  const file = require.resolve('../dist/reports/pdf');
  const cached = require.cache[file];
  delete require.cache[file];
  const pdf = await require(file).renderPdf(receipt(single[0]),now);
  require.cache[file] = cached;
  delete process.env.REPORT_SIGNATURE_BASE64;
  assert.equal(pdf.toString('ascii',0,4),'%PDF');
});
test('payment totals exclude dividends and combine partial payments',()=>{
  assert.equal(ledger(single,'','',true).rows.length,2);
  assert.equal(ledger(single,'','',false).rows.length,3);
  const statement = cycles(member,single,schedules,auctions);
  assert.deepEqual(statement.rows[5].slice(2,5), ['₹9,000.00','₹5,500.00','₹3,500.00']);
  assert.equal(statement.rows[6][4],'—');
  assert.equal(statement.metrics[1][1],'₹3,500.00');
  assert.equal(collections(members,single,week).facts[0][1],'₹1,000.00');
  const owed = collections(members,single,week,'Group',[],'',new Map([['m0',350000],['m1',100000]]));
  assert.equal(owed.metrics[1][1],'₹4,500.00');
  assert.equal(owed.facts[3][1],'2');
  const cash = {...member, chit_groups:{...member.chit_groups,accounting_type:'unaccounted'}};
  const cashStatement = cycles(cash,[{...single[0],source:'cash'}],[],[{auction_number:6,final_due_amount:900051}]);
  assert.deepEqual(cashStatement.rows[5].slice(2,5),['₹9,001.00','₹2,500.00','₹6,501.00']);
  assert.equal(collections([],[],week,undefined,[{id:'empty',name:'Empty'}]).rows.length,1);
  assert.equal(cycles({...member,participation_share:0.5},[],[],auctions).rows[0][2],'₹4,500.00');
});
if (process.env.SAMPLE_DIR) test('render all layouts',async()=>{
  const groups = members.map((m,i)=>({...m,chit_groups:{...m.chit_groups,id:'group'+i,name:['Kovai Gold 12','Marudham 20','Nilgiri 24','Siruvani 18','Kovai Gold 24','Kaveri 30'][i]}}));
  const monthEntries = [...single, ...[1,2,3].map(i=>({...entries[i], date:'2026-12-0'+(9-i)+'T07:12:00Z',
    member:{...groups[i], customers:member.customers},cycle:i+2,id:'DEMO-2612-015'+i,external:'pay_DEMO2026111'+i}))];
  const all = 'Ananya Kumar   /   DEMO-001   /   All groups';
  const groupEntries = [...entries, single[1], single[2]];
  const otherGroups = groups.slice(1).flatMap((m, i) => Array.from({length: [4,2,8,5,3][i]},
    (_, j) => ({...entries[i+1], member:m, amount: (j + 2)*150000, id:'DEMO-G'+i+'-'+j})));
  const reports = {
    receipt:receipt(single[0], positions(member,single,schedules,auctions)[5], 300000),
    staffreceipt:receipt({...entries[2],member,method:'upi',external:'UTR99812',collectedBy:'Ravi',cycle:5,amount:900000}, positions(member,single,schedules,auctions)[4], 0),
    long:cycles({...member,chit_groups:{...member.chit_groups,duration_months:40}},single,schedules,[...auctions.slice(0,5),{...auctions[5],winner_member_id:'m0',winner_prize_amount:10500000}]), weekly:ledger(single,identity(member),week,true,'Weekly'),
    monthly:ledger(monthEntries,all,periodRange('month',now).title,true,'Monthly'),
    transactions:ledger(monthEntries,all,periodRange('month',now).title,false),
    instalments:cycles(member,single,schedules,auctions),
    collections:collections([...members,...groups.slice(1)],[...groupEntries,...otherGroups],week,undefined,[],'Weekly',new Map([['m0',350000]])),
    group:collections(members,groupEntries,week,member.chit_groups.name,[],'',new Map([['m0',350000],['m3',1250000]])),
    multipage:ledger(Array(14).fill(single).flat(),identity(member),'All records',false),
  };
  for(const [name,report] of Object.entries(reports)) {
    const buffer = await renderPdf(report, now);
    fs.writeFileSync(process.env.SAMPLE_DIR+'/'+name+'.pdf',buffer);
  }
});

test('authenticated exports use server ownership and recorded amounts', async t => {
  const express = require('express');
  const { once } = require('node:events');
  const listen = async app => {
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  };
  const id = '10000000-0000-0000-0000-000000000001';
  const other = '20000000-0000-0000-0000-000000000002';
  const db = express();
  db.get('/auth/v1/user', (req,res) => res.json({id:req.headers.authorization === 'Bearer admin' ? 'admin' : 'user'}));
  db.get('/rest/v1/customers', (req,res) => res.json([{id:'customer'}]));
  db.get('/rest/v1/admin_users', (req,res) => res.json(req.query.id === 'eq.admin' ? [{id:'admin'}] : []));
  db.get('/rest/v1/chit_groups', (req,res) => res.json([member.chit_groups]));
  db.get('/rest/v1/chit_members', (req,res) => {
    if (req.query.customer_id !== 'eq.customer' && req.query.id) return res.sendStatus(403);
    res.json(req.query.id === 'eq.'+other ? [] : [{...member,id}]);
  });
  db.get('/rest/v1/cash_collections', (req,res) => {
    if(req.query.chit_member_id !== 'in.('+id+')') return res.sendStatus(403);
    res.json([{id:'record',chit_member_id:id,amount:250000,recorded_at:'2026-01-01T00:00:00Z',month_number:1}]);
  });
  db.get('/rest/v1/chit_member_transactions', (req,res) => res.json([]));
  for (const table of ['payment_schedules','auctions']) db.get('/rest/v1/'+table, (req,res) => res.json([]));
  process.env.SUPABASE_URL = await listen(db);
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';
  process.env.REPORT_SIGNATURE_BASE64 = fs.readFileSync('report-assets/logo.png').toString('base64');
  const api = express();
  api.use(express.json(),require('../dist/reports/router').reportRouter);
  const url = await listen(api);
  const post = (body, role='member', auth=true) => fetch(url+'/'+role,{method:'POST',
    headers:{'Content-Type':'application/json',...(auth ? {Authorization:'Bearer test'} : {})},body:JSON.stringify(body)});
  assert.equal((await post({kind:'payments'},'member',false)).status,401);
  assert.equal((await post({kind:'collections'},'admin')).status,401);
  assert.equal((await post({kind:'collections'})).status,400);
  for (const groupId of [undefined,other]) {
    const response = await fetch(url+'/admin',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer admin'},
      body:JSON.stringify({kind:'collections',groupId,period:'lastWeek'})});
    assert.equal(response.status,200);
  }
  assert.equal((await post({kind:'receipts',membershipId:other,customerId:'other'})).status,404);
  assert.equal((await post({kind:'receipt',membershipId:id,reference:'unknown'})).status,404);
  const list = await (await post({kind:'receipts',membershipId:id,amount:123})).json();
  assert.equal(list.receipts[0].amount,'₹2,500.00');
  const res = await post({kind:'receipt',membershipId:id,reference:'record'});
  assert.equal(res.headers.get('cache-control'),'private, no-store');
  assert.equal(Buffer.from((await res.json()).pdf,'base64').toString('ascii',0,4),'%PDF');
});
