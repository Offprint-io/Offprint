// Renaming a connected agent: the name rides refreshes and reconnects, shows
// in provenance, clears back to the client's own, and never leaks across
// users. Runs only when DATABASE_URL is set.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { oauthClients, oauthTokens } from "@/lib/db/schema";
import {
  issueTokenPair,
  renameConnectedClient,
  rotateRefreshToken,
  verifyAccessToken,
} from "@/lib/oauth/tokens";
import {
  cleanupUsers,
  createUsers,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";

const run = runIntegration ? describe : describe.skip;
let a: TestUser;
let b: TestUser;
let clientRowId: string;

const nameOf = async (token: string) =>
  (await verifyAccessToken(new Request("http://x"), token))?.extra
    ?.oauthClientName;

run("rename a connected agent (integration)", () => {
  beforeAll(async () => {
    [a, b] = await createUsers("rn", 2);
    const [c] = await db
      .insert(oauthClients)
      .values({
        clientId: `rename-${a.id}`,
        registrationType: "dcr",
        clientName: "Claude",
        redirectUris: ["http://localhost/cb"],
      })
      .returning({ id: oauthClients.id });
    clientRowId = c.id;
  });

  afterAll(async () => {
    await db.delete(oauthTokens).where(eq(oauthTokens.clientId, clientRowId));
    await db.delete(oauthClients).where(eq(oauthClients.id, clientRowId));
    await cleanupUsers([a.id, b.id]);
  });

  const connect = (u: TestUser) =>
    issueTokenPair({
      clientId: clientRowId,
      userId: u.id,
      scopes: ["docs:write"],
    });

  it("uses the client's own name until renamed", async () => {
    const pair = await connect(a);
    expect(await nameOf(pair.accessToken)).toBe("Claude");
  });

  it("applies the new name to live tokens at once, for this user only", async () => {
    const mine = await connect(a);
    const theirs = await connect(b);
    expect(
      await renameConnectedClient({
        userId: a.id,
        clientRowId,
        name: "  Research   bot ",
      }),
    ).toEqual({ ok: true });
    expect(await nameOf(mine.accessToken)).toBe("Research bot");
    expect(await nameOf(theirs.accessToken)).toBe("Claude");
  });

  it("survives a refresh and a reconnect", async () => {
    const pair = await connect(a);
    expect(await nameOf(pair.accessToken)).toBe("Research bot");
    const rotated = await rotateRefreshToken(pair.refreshToken, clientRowId);
    if (!rotated.ok) throw new Error("rotation failed");
    expect(await nameOf(rotated.pair.accessToken)).toBe("Research bot");
  });

  it("rejects an over-long name and changes nothing", async () => {
    const r = await renameConnectedClient({
      userId: a.id,
      clientRowId,
      name: "x".repeat(61),
    });
    expect(r.ok).toBe(false);
    const pair = await connect(a);
    expect(await nameOf(pair.accessToken)).toBe("Research bot");
  });

  it("a blank name restores the client's own, for good", async () => {
    await renameConnectedClient({ userId: a.id, clientRowId, name: "  " });
    const pair = await connect(a);
    expect(await nameOf(pair.accessToken)).toBe("Claude");
    const rotated = await rotateRefreshToken(pair.refreshToken, clientRowId);
    if (!rotated.ok) throw new Error("rotation failed");
    expect(await nameOf(rotated.pair.accessToken)).toBe("Claude");
  });
});
