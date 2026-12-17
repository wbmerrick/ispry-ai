// DynamoDB storage for the AWS copy of the free site (replaces Cloudflare D1).
// One table, one string key "pk". Holds only: daily counters (hashed IP, no
// content), waitlist emails, and employer/clinician inquiries. Never chat text.

const DAY_SECONDS = 86400;

/** Default client, loaded on first use so tests never need the AWS SDK. */
async function defaultClient() {
  const { DynamoDBClient, UpdateItemCommand, PutItemCommand } = await import("@aws-sdk/client-dynamodb");
  const client = new DynamoDBClient({});
  return {
    update: (input) => client.send(new UpdateItemCommand(input)),
    put: (input) => client.send(new PutItemCommand(input)),
  };
}

export function makeStore({ table = process.env.ISPRY_TABLE, client } = {}) {
  let ready = client ? Promise.resolve(client) : null;
  const db = () => (ready ||= defaultClient());

  return {
    /** Add 1 to a counter and return the new value. ttlDays 0 keeps it forever. */
    async bump(key, ttlDays = 3, now = Date.now()) {
      const names = { "#n": "n" };
      const values = { ":one": { N: "1" } };
      let expr = "ADD #n :one";
      if (ttlDays > 0) {
        names["#e"] = "expires";
        values[":e"] = { N: String(Math.floor(now / 1000) + ttlDays * DAY_SECONDS) };
        expr += " SET #e = if_not_exists(#e, :e)";
      }
      const out = await (await db()).update({
        TableName: table,
        Key: { pk: { S: key } },
        UpdateExpression: expr,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: "UPDATED_NEW",
      });
      return Number(out?.Attributes?.n?.N || 0);
    },

    /** Waitlist: one row per email; a repeat sign-up updates the city. */
    async addWaitlist({ email, city, source }, now = new Date()) {
      await (await db()).update({
        TableName: table,
        Key: { pk: { S: `waitlist#${email}` } },
        UpdateExpression: "SET #c = :c, #s = if_not_exists(#s, :s), #t = if_not_exists(#t, :t)",
        ExpressionAttributeNames: { "#c": "city", "#s": "source", "#t": "created_at" },
        ExpressionAttributeValues: { ":c": { S: city || "-" }, ":s": { S: source || "-" }, ":t": { S: now.toISOString() } },
      });
    },

    async addInterest({ kind, name, email, details }, now = new Date()) {
      const id = `${now.toISOString()}#${Math.random().toString(36).slice(2, 8)}`;
      await (await db()).put({
        TableName: table,
        Item: {
          pk: { S: `interest#${kind}#${id}` },
          kind: { S: kind },
          name: { S: name },
          email: { S: email },
          details: { S: JSON.stringify(details) },
          created_at: { S: now.toISOString() },
        },
      });
    },
  };
}
