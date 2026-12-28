import _ from "lodash";
import db from "../db";
import { RecordDetails } from "../../util/atprotoTools";
import { ProxyAuditLog, RepoAuditLog } from "../model";

export async function getAuditLogs(
  target: { aclId: number } | { targetDid: string },
  limit: number = 100,
  attachRecords?: boolean,
) {
  let query = db.selectFrom("proxyAuditLogs");

  if ("aclId" in target) {
    query = query.where("aclId", "=", target.aclId);
  } else {
    const allUserAclIds = db
      .selectFrom("accessControls")
      .select("id")
      .where("targetDid", "=", target.targetDid);
    query = query.where("aclId", "in", allUserAclIds);
  }

  query = query.orderBy("createdAt", "desc").limit(limit);

  const rows = await query.selectAll().execute();

  let output: (ProxyAuditLog & { records?: RepoAuditLog[] })[] = rows;

  // hacky relationship nesting
  if (attachRecords) {
    const recordRows = await db
      .selectFrom("repoAuditLogs")
      .where(
        "auditLogId",
        "in",
        rows.map((row) => row.id),
      )
      .selectAll()
      .execute();
    const groupedRecords = _.groupBy(recordRows, "auditLogId");

    output = output.map((m) => ({
      ...m,
      records: groupedRecords[m.id] ?? [],
    }));
  }

  return output;
}

export async function getRecentAuditLogs(limit: number = 100) {
  return await db
    .selectFrom("proxyAuditLogs")
    .orderBy("createdAt", "desc")
    .leftJoin("accessControls", "accessControls.id", "proxyAuditLogs.aclId")
    .limit(limit)
    .select([
      "proxyAuditLogs.id",
      "proxyAuditLogs.xrpcCall",
      "proxyAuditLogs.matchedScope",
      "proxyAuditLogs.method",
      "proxyAuditLogs.qp",
      "proxyAuditLogs.createdAt as createdAt",
      "accessControls.targetDid as targetDid",
      "accessControls.actorDid as actorDid",
    ])
    .execute();
}

export async function createAuditLogEvent(
  aclId: number,
  proxyTokenId: number,
  event: {
    xrpcCall: string;
    matchedScope: string;
    method: string;
    qp: string;
    body: string | undefined;
    responseBody: string | null;
  },
  records: RecordDetails[] | undefined,
  actor: { did: string; ip: string; userAgent?: string },
  target: { did: string },
) {
  await db.transaction().execute(async (trx) => {
    const log = await trx
      .insertInto("proxyAuditLogs")
      .values({
        aclId,
        proxyTokenId,
        ip: actor.ip,
        userAgent: actor.userAgent,
        xrpcCall: event.xrpcCall,
        matchedScope: event.matchedScope,
        method: event.method,
        qp: event.qp,
        body: event.body,
        responseBody: event.responseBody,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    if (records && records?.length > 0) {
      await trx
        .insertInto("repoAuditLogs")
        .values(
          records.map((ev) => ({
            targetDid: target.did,
            actorDid: actor.did,
            auditLogId: log.id,
            action: ev.operation,
            record: JSON.stringify(
              _.pickBy(
                ev,
                (v, k) => !["operationSource", "operation"].includes(k),
              ),
            ),
          })),
        )
        .execute();
    }
  });
}
