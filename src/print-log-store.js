"use strict";
const { buildSafeLogQuery } = require("./log-query-guard");
const { replayCodeSql, reasonForReplayCode } = require("./reprint-capability");

function makePrintLogStore(db) {
  const ready = () => db.whenPrintReady ? db.whenPrintReady() : db.whenReady();
  const get = (sql, args) => new Promise((yes,no) => db.get(sql,args,(e,r)=>e?no(e):yes(r)));
  const all = (sql, args) => new Promise((yes,no) => db.all(sql,args,(e,r)=>e?no(e):yes(r)));
  const run = (sql, args) => new Promise((yes,no) => db.run(sql,args,function(e){return e?no(e):yes(this.changes)}));
  async function query(payload) {
    const {whereClause, params, orderBy, limit, offset} = buildSafeLogQuery(payload);
    await ready();
    // One SQLite snapshot: an exact count, a bounded page of IDs, then point lookups of metadata.
    // Even if the last page disappears, this same statement returns the new last page (no IPC retry).
    const sql = [
      "WITH cnt AS MATERIALIZED (SELECT count(*) n FROM print_logs"+whereClause+"),",
      "meta AS MATERIALIZED (SELECT n __total,min(?,max(1,(n+?-1)/?)) __page FROM cnt),",
      "chosen AS MATERIALIZED (SELECT id AS keyId FROM print_logs"+whereClause+orderBy+
      " LIMIT ? OFFSET (SELECT (__page-1)*? FROM meta))",
      "SELECT __total,__page,id,timestamp,clientType,printer,templateId,pageNum,status,errorMessage,",
      "CASE WHEN id IS NOT NULL THEN ("+replayCodeSql+") END AS replayCode",
      "FROM meta LEFT JOIN chosen ON 1 LEFT JOIN print_logs ON id=keyId"+orderBy,
    ].join(" ");
    const data=await all(sql,[...params,1+offset/limit,limit,limit,...params,limit,limit]);
    if (!data.length || !Number.isSafeInteger(data[0].__total)) throw Error("打印记录查询返回异常");
    const rows=data.filter(r=>r.id!==null).map(({__page,__total,...row})=>({
      ...row, rePrintAble:row.replayCode==="READY"?1:0, replayReason:reasonForReplayCode(row.replayCode),
    }));
    return {rows,total:data[0].__total,currentPage:data[0].__page};
  }
  async function count() {
    await ready();
    return get("SELECT count(*) total,coalesce(max(id),0) maxId FROM print_logs",[]);
  }
  async function clear(snapshot) {
    if (!snapshot || !Number.isSafeInteger(snapshot.total) || snapshot.total<1 ||
        !Number.isSafeInteger(snapshot.maxId) || snapshot.maxId<1) throw Error("未确认全部打印记录的数量，请重新确认");
    await ready();
    // Both uncorrelated subqueries and DELETE are inside one atomic SQLite write statement.
    const affected=await run("DELETE FROM print_logs WHERE (SELECT count(*) FROM print_logs)=? AND (SELECT max(id) FROM print_logs)=?",[snapshot.total,snapshot.maxId]);
    if(affected!==snapshot.total) throw Error("打印记录已变化，未删除任何记录，请重新确认");
    return {affected};
  }
  async function findForReprint(id) {
    if (!Number.isSafeInteger(id) || id<1) throw Error("打印记录 ID 无效");
    await ready();
    const row=await get("SELECT id,printer,status,rePrintAble,data FROM print_logs WHERE id=?",[id]);
    if(!row) throw Error("打印记录已不存在，请刷新列表");
    return row;
  }
  return {query,count,clear,findForReprint};
}
module.exports = { makePrintLogStore };
