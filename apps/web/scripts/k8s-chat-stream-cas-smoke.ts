import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { claimChatActiveStreamId } from "../lib/db/sessions.ts";

const CLAIMANT_COUNT = 20;

async function main(): Promise<void> {
  const databaseUrl = process.env.POSTGRES_URL;
  if (!databaseUrl) {
    throw new Error("POSTGRES_URL is required");
  }

  const fixtureSql = postgres(databaseUrl, { max: 1 });
  const fixtureId = randomUUID();
  const userId = `k8s-cas-user-${fixtureId}`;
  const sessionId = `k8s-cas-session-${fixtureId}`;
  const chatId = `k8s-cas-chat-${fixtureId}`;
  const claimantIds = Array.from(
    { length: CLAIMANT_COUNT },
    (_, index) => `k8s-cas-run-${index}-${fixtureId}`,
  );

  try {
    await fixtureSql.begin(async (sql) => {
      await sql`
        insert into users (id, username)
        values (${userId}, ${userId})
      `;
      await sql`
        insert into sessions (id, user_id, title)
        values (${sessionId}, ${userId}, 'Kubernetes CAS smoke fixture')
      `;
      await sql`
        insert into chats (id, session_id, title)
        values (${chatId}, ${sessionId}, 'Kubernetes CAS smoke fixture')
      `;
    });

    const claims = await Promise.all(
      claimantIds.map(async (runId) => ({
        runId,
        claimed: await claimChatActiveStreamId(chatId, runId),
      })),
    );
    const winners = claims.filter(({ claimed }) => claimed);
    if (winners.length !== 1) {
      throw new Error(
        `Expected exactly one CAS winner, observed ${winners.length}`,
      );
    }

    const rows = await fixtureSql<[{ active_stream_id: string | null }]>`
      select active_stream_id from chats where id = ${chatId}
    `;
    const databaseWinner = rows[0]?.active_stream_id;
    if (databaseWinner !== winners[0]?.runId) {
      throw new Error(
        "The database winner does not match the successful claim",
      );
    }

    console.log(
      `PostgreSQL chat stream CAS smoke passed (${CLAIMANT_COUNT} concurrent claimants)`,
    );
  } finally {
    await fixtureSql`delete from users where id = ${userId}`.catch(() => {});
    await fixtureSql.end({ timeout: 5 });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
