// Webhooks against the dev database: plan gating and limits for every plan,
// grants and overrides, lapse, the SSRF guard, signing, delivery logging,
// the capped failure email, auto-pause, and which events reach which
// endpoint. Nothing leaves the machine: the transport, the DNS resolver and
// the after() scheduler are swapped for fakes (setWebhookRuntime), and email
// lands in the suppressed outbox. The one test of the real transport talks
// to a server on localhost. Runs only when DATABASE_URL is set.
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { asc, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { grantPlan, revokePlanGrant } from "@/ee/lib/plan-admin";
import { PLANS, type PlanId } from "@/ee/lib/plans";
import {
  createComment,
  listFeedback,
  replyToComment,
  resolveComment,
} from "@/lib/comments";
import { db } from "@/lib/db/client";
import { webhookDeliveries, webhookEndpoints } from "@/lib/db/schema";
import { createDocument, updateDocument } from "@/lib/documents";
import { emailOutbox, resetEmailOutbox } from "@/lib/email";
import { UPGRADE_URL } from "@/lib/entitlements";
import { addMemberByHandle } from "@/lib/members";
import { createProject } from "@/lib/projects";
import { recordReviewDecision, requestReview } from "@/lib/reviews";
import {
  cleanupUsers,
  clearGrants,
  clearOverrides,
  createUsers,
  expectToolError,
  grant,
  must,
  override,
  runIntegration,
  type TestUser,
} from "@/lib/testing/fixtures";
import {
  AUTO_PAUSE_AFTER,
  applyWebhookLimits,
  assertSafeWebhookUrl,
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  emitWebhookEvent,
  getWebhookEndpointDeliveries,
  httpTransport,
  isBlockedAddress,
  listWebhookEndpoints,
  pauseWebhookEndpoint,
  resumeWebhookEndpoint,
  setWebhookRuntime,
  type TransportRequest,
  updateWebhookEndpoint,
  WEBHOOK_EVENT_TYPES,
  webhookSignature,
} from "@/lib/webhooks";

const run = runIntegration ? describe : describe.skip;

// ---------------------------------------------------------------------------
// The fake outside world.
// ---------------------------------------------------------------------------

const PUBLIC_IP = "93.184.215.14";
const pending: Promise<void>[] = [];
const sent: TransportRequest[] = [];
let respond: (req: TransportRequest) => Promise<{ status: number }> =
  async () => ({ status: 200 });
// hostname → addresses; anything unlisted resolves to a public address.
const dnsTable = new Map<string, string[]>();
let restoreRuntime: () => void = () => {};

// Run every after() task the tests scheduled, including ones scheduled
// while running (a dispatch never schedules more, but be safe).
async function flush() {
  while (pending.length) await Promise.all(pending.splice(0));
}

function hostOf(url: string) {
  return new URL(url).hostname;
}

let n = 0;
// A unique public host per endpoint, so tests can repoint its DNS.
function freshUrl(path = "hook") {
  n += 1;
  return `https://hooks-${n}-${Date.now()}.example.com/${path}`;
}

async function deliveriesFor(endpointId: string) {
  return db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId))
    .orderBy(asc(webhookDeliveries.attemptedAt));
}

async function endpointRow(id: string) {
  return must(
    await db.query.webhookEndpoints.findFirst({
      where: eq(webhookEndpoints.id, id),
    }),
    "endpoint",
  );
}

// Emit an event with a fixed payload for a user's documents, then run it.
async function fire(
  ownerId: string,
  projectId: string,
  type: (typeof WEBHOOK_EVENT_TYPES)[number] = "comment.created",
) {
  emitWebhookEvent({
    ownerId,
    projectId,
    type,
    payload: async () => ({ at: new Date().toISOString(), test: true }),
  });
  await flush();
}

async function defaultProjectOf(u: TestUser) {
  const { document } = await createDocument({
    author: { userId: u.id, kind: "human" },
    title: "Project probe",
    markdown: "probe",
  });
  return document.projectId;
}

const users: TestUser[] = [];

run("webhooks (integration)", () => {
  beforeAll(async () => {
    restoreRuntime = setWebhookRuntime({
      schedule: (task) => {
        pending.push(task());
      },
      transport: async (req) => {
        sent.push(req);
        return respond(req);
      },
      resolve: async (hostname) => dnsTable.get(hostname) ?? [PUBLIC_IP],
    });
  });

  afterAll(async () => {
    await flush();
    restoreRuntime();
    await cleanupUsers(users.map((u) => u.id));
  });

  beforeEach(() => {
    sent.length = 0;
    respond = async () => ({ status: 200 });
    resetEmailOutbox();
  });

  afterEach(async () => {
    await flush();
  });

  async function newUsers(prefix: string, count: number) {
    const made = await createUsers(prefix, count);
    users.push(...made);
    return made;
  }

  // -------------------------------------------------------------------------
  describe("plan gating and limits", () => {
    const expectedLimit: Record<PlanId, number | null> = {
      free: 0,
      pro: 5,
      team: 50,
      comp: 5,
      legacy: 5,
      partner: 5,
    };

    it("the catalogue matches the decided limits", () => {
      for (const plan of Object.keys(expectedLimit) as PlanId[]) {
        expect(PLANS[plan].limits.maxWebhooks).toBe(expectedLimit[plan]);
        expect(PLANS[plan].features.webhooks).toBe(plan !== "free");
      }
    });

    it("Free cannot add an endpoint, and the error carries the upgrade link", async () => {
      const [free] = await newUsers("whfree", 1);
      const err = await expectToolError(
        createWebhookEndpoint({
          userId: free.id,
          url: freshUrl(),
          eventTypes: [...WEBHOOK_EVENT_TYPES],
        }),
        "forbidden",
      );
      expect(err.message).toContain(UPGRADE_URL);
    });

    for (const plan of ["pro", "team", "comp", "legacy", "partner"] as const) {
      it(`${plan}: adds up to ${expectedLimit[plan]} endpoints, then refuses with the upgrade link`, async () => {
        const [u] = await newUsers(`wh${plan}`, 1);
        await grant(u.id, plan);
        const limit = must(expectedLimit[plan]);
        // Fill all but the last slot directly, then cross the line through
        // the real function.
        if (limit > 1) {
          await db.insert(webhookEndpoints).values(
            Array.from({ length: limit - 1 }, () => ({
              ownerId: u.id,
              url: freshUrl(),
              secret: "whsec_test",
              eventTypes: [...WEBHOOK_EVENT_TYPES],
            })),
          );
        }
        const { endpoint, secret } = await createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        });
        expect(secret).toMatch(/^whsec_/);
        expect(endpoint.eventTypes).toEqual(["comment.created"]);
        const err = await expectToolError(
          createWebhookEndpoint({
            userId: u.id,
            url: freshUrl(),
            eventTypes: ["comment.created"],
          }),
          "quota_exceeded",
        );
        expect(err.message).toContain(UPGRADE_URL);
        expect(err.message).toContain(`(${limit})`);
      });
    }

    it("overrides: Free with the feature and a limit of 2 gets exactly 2", async () => {
      const [u] = await newUsers("whov", 1);
      await override(u.id, "webhooks", 1);
      await override(u.id, "maxWebhooks", 2);
      for (let i = 0; i < 2; i++) {
        await createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        });
      }
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        }),
        "quota_exceeded",
      );
    });

    it("overrides: a raised limit without the feature still refuses", async () => {
      const [u] = await newUsers("whovf", 1);
      await override(u.id, "maxWebhooks", 3);
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        }),
        "forbidden",
      );
    });

    it("overrides: Pro with the feature switched off refuses; null lifts the cap", async () => {
      const [u] = await newUsers("whovp", 1);
      await grant(u.id, "pro");
      await override(u.id, "webhooks", 0);
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        }),
        "forbidden",
      );
      await clearOverrides(u.id);
      await override(u.id, "maxWebhooks", null);
      await db.insert(webhookEndpoints).values(
        Array.from({ length: 6 }, () => ({
          ownerId: u.id,
          url: freshUrl(),
          secret: "whsec_test",
          eventTypes: [...WEBHOOK_EVENT_TYPES],
        })),
      );
      await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
    });

    it("an expired grant stops new endpoints", async () => {
      const [u] = await newUsers("whexp", 1);
      await grant(u.id, "pro", { expiresAt: new Date(Date.now() - 1000) });
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        }),
        "forbidden",
      );
    });

    it("rejects an empty or unknown event list, and a project that isn't yours", async () => {
      const [u, other] = await newUsers("whin", 2);
      await grant(u.id, "pro");
      await grant(other.id, "pro");
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["document.deleted"],
        }),
        "invalid_input",
      );
      const theirs = await createProject(other.id, "Theirs");
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
          projectIds: [theirs.id],
        }),
        "not_found",
      );
    });
  });

  // -------------------------------------------------------------------------
  describe("lapse", () => {
    it("pauses every endpoint when the plan lapses, delivers nothing, and resumes on upgrade; nothing is deleted", async () => {
      const [u] = await newUsers("whlapse", 1);
      await grant(u.id, "pro");
      const projectId = await defaultProjectOf(u);
      const made = [];
      for (let i = 0; i < 3; i++) {
        made.push(
          (
            await createWebhookEndpoint({
              userId: u.id,
              url: freshUrl(),
              eventTypes: ["comment.created"],
            })
          ).endpoint,
        );
      }
      await clearGrants(u.id);
      await fire(u.id, projectId);
      expect(sent).toHaveLength(0);
      for (const e of made) {
        const row = await endpointRow(e.id);
        expect(row.pausedReason).toBe("plan");
        expect(await deliveriesFor(e.id)).toHaveLength(0);
      }
      // The owner can't resume past the plan.
      await expectToolError(
        resumeWebhookEndpoint(u.id, made[0].id),
        "quota_exceeded",
        UPGRADE_URL,
      );

      await grant(u.id, "pro");
      await fire(u.id, projectId);
      expect(sent).toHaveLength(3);
      for (const e of made)
        expect((await endpointRow(e.id)).pausedAt).toBeNull();
    });

    it("a lower limit keeps the oldest endpoints running and pauses the rest", async () => {
      const [u] = await newUsers("whdown", 1);
      await grant(u.id, "pro");
      const projectId = await defaultProjectOf(u);
      const made = [];
      for (let i = 0; i < 3; i++) {
        made.push(
          (
            await createWebhookEndpoint({
              userId: u.id,
              url: freshUrl(),
              eventTypes: ["comment.created"],
            })
          ).endpoint,
        );
      }
      await override(u.id, "maxWebhooks", 1);
      await fire(u.id, projectId);
      expect(sent.map((r) => r.url.toString())).toEqual([made[0].url]);
      expect((await endpointRow(made[1].id)).pausedReason).toBe("plan");
      expect((await endpointRow(made[2].id)).pausedReason).toBe("plan");

      // Deleting the running one frees the slot for the next oldest.
      await deleteWebhookEndpoint(u.id, made[0].id);
      expect((await endpointRow(made[1].id)).pausedAt).toBeNull();
      expect((await endpointRow(made[2].id)).pausedReason).toBe("plan");
    });

    it("plan changes made by an admin apply right away, without waiting for an event", async () => {
      const [u, admin] = await newUsers("whadm", 2);
      await grantPlan({
        userId: u.id,
        plan: "pro",
        reason: "test",
        actorId: admin.id,
        expiresAt: null,
      });
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      await revokePlanGrant({ userId: u.id, actorId: admin.id });
      expect((await endpointRow(endpoint.id)).pausedReason).toBe("plan");
    });

    it("leaves endpoints paused by their owner or by failures alone", async () => {
      const [u] = await newUsers("whkeep", 1);
      await grant(u.id, "pro");
      const a = (
        await createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        })
      ).endpoint;
      await pauseWebhookEndpoint(u.id, a.id);
      await applyWebhookLimits(u.id);
      expect((await endpointRow(a.id)).pausedReason).toBe("owner");
    });
  });

  // -------------------------------------------------------------------------
  describe("SSRF guard", () => {
    it("classifies addresses", () => {
      for (const blocked of [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "172.31.255.255",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",
        "224.0.0.1",
        "255.255.255.255",
        "::1",
        "::",
        "fe80::1",
        "fd00:ec2::254",
        "fc00::1",
        "::ffff:127.0.0.1",
        "::ffff:7f00:1",
        "::ffff:169.254.169.254",
        "64:ff9b::a00:1",
        "not-an-ip",
      ]) {
        expect(isBlockedAddress(blocked), blocked).toBe(true);
      }
      for (const open of [
        PUBLIC_IP,
        "8.8.8.8",
        "172.32.0.1",
        "2606:4700::1111",
      ]) {
        expect(isBlockedAddress(open), open).toBe(false);
      }
    });

    it("rejects non-https, credentials, private literals, and hosts resolving inward", async () => {
      dnsTable.set("inward.example.com", ["10.0.0.5"]);
      dnsTable.set("metadata.example.com", ["169.254.169.254"]);
      dnsTable.set("mixed.example.com", [PUBLIC_IP, "127.0.0.1"]);
      dnsTable.set("nowhere.example.com", []);
      for (const url of [
        "http://hooks.example.com/x",
        "ftp://hooks.example.com/x",
        "https://user:pw@hooks.example.com/x",
        "https://127.0.0.1/x",
        "https://10.0.0.1/x",
        "https://169.254.169.254/latest/meta-data",
        "https://[::1]/x",
        "https://[fd00:ec2::254]/x",
        "https://[::ffff:127.0.0.1]/x",
        "https://inward.example.com/x",
        "https://metadata.example.com/x",
        "https://mixed.example.com/x",
        "https://nowhere.example.com/x",
        "not a url",
        "http://127.0.0.1:3000/x",
      ]) {
        await expectToolError(assertSafeWebhookUrl(url), "invalid_input");
      }
      expect((await assertSafeWebhookUrl(`https://${PUBLIC_IP}/x`)).host).toBe(
        PUBLIC_IP,
      );
      expect(
        (await assertSafeWebhookUrl("https://hooks.example.com/x")).hostname,
      ).toBe("hooks.example.com");
    });

    it("allows http://localhost outside production only", async () => {
      expect((await assertSafeWebhookUrl("http://localhost:4000/x")).port).toBe(
        "4000",
      );
      vi.stubEnv("NODE_ENV", "production");
      try {
        await expectToolError(
          assertSafeWebhookUrl("http://localhost:4000/x"),
          "invalid_input",
        );
        dnsTable.set("localhost", ["127.0.0.1"]);
        await expectToolError(
          assertSafeWebhookUrl("https://localhost/x"),
          "invalid_input",
        );
      } finally {
        dnsTable.delete("localhost");
        vi.unstubAllEnvs();
      }
    });

    it("refuses to save an unsafe endpoint", async () => {
      const [u] = await newUsers("whssrf", 1);
      await grant(u.id, "pro");
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: "https://169.254.169.254/",
          eventTypes: ["comment.created"],
        }),
        "invalid_input",
      );
      expect(await listWebhookEndpoints(u.id)).toHaveLength(0);
    });

    it("re-checks at delivery: a host that now resolves inward is never contacted, and the attempt is logged as failed", async () => {
      const [u] = await newUsers("whrebind", 1);
      await grant(u.id, "pro");
      const projectId = await defaultProjectOf(u);
      const url = freshUrl();
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url,
        eventTypes: ["comment.created"],
      });
      dnsTable.set(hostOf(url), ["127.0.0.1"]);
      await fire(u.id, projectId);
      expect(sent).toHaveLength(0);
      const [d] = await deliveriesFor(endpoint.id);
      expect(d.status).toBe("failed");
      expect(d.responseCode).toBeNull();
      expect(d.error).toContain("public internet address");
    });

    describe("the real transport", () => {
      let server: Server;
      let port = 0;
      const hits: string[] = [];

      beforeAll(async () => {
        server = createServer((req, res) => {
          hits.push(req.url ?? "");
          if (req.url === "/hang") return; // never answers
          if (req.url === "/redirect") {
            res.writeHead(302, { Location: "/target" });
            res.end();
            return;
          }
          res.writeHead(204);
          res.end();
        });
        await new Promise<void>((resolve) =>
          server.listen(0, "127.0.0.1", resolve),
        );
        port = (server.address() as AddressInfo).port;
      });

      afterAll(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      });

      it("gives up on a receiver that never answers", async () => {
        await expect(
          httpTransport({
            url: new URL(`http://localhost:${port}/hang`),
            headers: {},
            body: "{}",
            timeoutMs: 200,
          }),
        ).rejects.toThrow(/timed out after 200ms/);
      });

      it("never follows a redirect", async () => {
        hits.length = 0;
        const res = await httpTransport({
          url: new URL(`http://localhost:${port}/redirect`),
          headers: {},
          body: "{}",
          timeoutMs: 2000,
        });
        expect(res.status).toBe(302);
        expect(hits).toEqual(["/redirect"]);
      });

      it("in production, refuses to connect to a name that resolves to loopback", async () => {
        hits.length = 0;
        vi.stubEnv("NODE_ENV", "production");
        try {
          await expect(
            httpTransport({
              url: new URL(`http://localhost:${port}/x`),
              headers: {},
              body: "{}",
              timeoutMs: 2000,
            }),
          ).rejects.toThrow(/non-public/);
        } finally {
          vi.unstubAllEnvs();
        }
        expect(hits).toEqual([]);
      });
    });
  });

  // -------------------------------------------------------------------------
  describe("delivery", () => {
    let owner: TestUser;
    let commenter: TestUser;

    beforeAll(async () => {
      [owner, commenter] = await newUsers("whdel", 2);
      await grant(owner.id, "pro");
    });

    it("signs the body with the endpoint's secret and a timestamp, and sends the get_feedback shape", async () => {
      const { endpoint, secret } = await createWebhookEndpoint({
        userId: owner.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      const { document } = await createDocument({
        author: { userId: owner.id, kind: "human" },
        title: "Signed",
        markdown: "Signed passage here.",
      });
      await addMemberByHandle(
        owner.id,
        document.id,
        commenter.handle,
        "commenter",
      );
      const comment = await createComment({
        author: { userId: commenter.id, kind: "human" },
        documentId: document.id,
        body: "Looks good.",
        quote: "Signed passage",
      });
      await flush();

      expect(sent).toHaveLength(1);
      const req = sent[0];
      const ts = Number(req.headers["Offprint-Timestamp"]);
      expect(Math.abs(ts - Date.now() / 1000)).toBeLessThan(60);
      expect(req.headers["Offprint-Signature"]).toBe(
        `v1=${createHmac("sha256", secret).update(`${ts}.${req.body}`).digest("hex")}`,
      );
      expect(req.headers["Offprint-Signature"]).toBe(
        webhookSignature(secret, ts, req.body),
      );
      // A different secret or a shifted timestamp doesn't verify.
      expect(webhookSignature("whsec_other", ts, req.body)).not.toBe(
        req.headers["Offprint-Signature"],
      );
      expect(webhookSignature(secret, ts + 1, req.body)).not.toBe(
        req.headers["Offprint-Signature"],
      );
      expect(req.headers["Offprint-Event"]).toBe("comment.created");
      expect(req.headers["Content-Type"]).toBe("application/json");

      const body = JSON.parse(req.body);
      expect(req.headers["Offprint-Event-Id"]).toBe(body.id);
      const [polled] = (
        await listFeedback(owner.id, { documentId: document.id }, { limit: 5 })
      ).events;
      expect(body).toMatchObject({
        type: "comment.created",
        at: polled.at,
        comment_id: comment.id,
        thread_id: comment.id,
        document_id: document.id,
        document_title: "Signed",
        author: `@${commenter.handle}`,
        author_kind: "human",
        body: "Looks good.",
        quote: "Signed passage",
        anchor_status: "anchored",
      });
      expect(body.url).toMatch(
        new RegExp(`/@${owner.handle}/${document.slug}$`),
      );

      const [d] = await deliveriesFor(endpoint.id);
      expect(d).toMatchObject({
        status: "succeeded",
        responseCode: 200,
        error: null,
        eventType: "comment.created",
        eventId: body.id,
      });
      expect(d.payload).toEqual(body);
      await deleteWebhookEndpoint(owner.id, endpoint.id);
    });

    it("logs every attempt: success, error status, redirect, and a transport failure", async () => {
      const { endpoint } = await createWebhookEndpoint({
        userId: owner.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      const projectId = await defaultProjectOf(owner);
      for (const outcome of [200, 500, 302, "throw"] as const) {
        respond = async () => {
          if (outcome === "throw") throw new Error("timed out after 5000ms");
          return { status: outcome };
        };
        await fire(owner.id, projectId);
      }
      const rows = await deliveriesFor(endpoint.id);
      expect(rows.map((r) => [r.status, r.responseCode])).toEqual([
        ["succeeded", 200],
        ["failed", 500],
        ["failed", 302],
        ["failed", null],
      ]);
      expect(rows[1].error).toBe("Endpoint answered 500");
      expect(rows[2].error).toBe("Redirect (302) not followed");
      expect(rows[3].error).toBe("timed out after 5000ms");
      // One attempt per event: four events, four POSTs, no retries.
      expect(sent).toHaveLength(4);
      await deleteWebhookEndpoint(owner.id, endpoint.id);
    });

    it("sends each event only to endpoints that asked for it, and only for documents in their scope", async () => {
      const [u, editor] = await newUsers("whscope", 2);
      await grant(u.id, "pro");
      await grant(editor.id, "pro");
      const defaultProject = await defaultProjectOf(u);
      const other = await createProject(u.id, "Scoped");
      const all = (
        await createWebhookEndpoint({
          userId: u.id,
          url: freshUrl("all"),
          eventTypes: [...WEBHOOK_EVENT_TYPES],
        })
      ).endpoint;
      const resolvedOnly = (
        await createWebhookEndpoint({
          userId: u.id,
          url: freshUrl("resolved"),
          eventTypes: ["comment.resolved"],
        })
      ).endpoint;
      const scoped = (
        await createWebhookEndpoint({
          userId: u.id,
          url: freshUrl("scoped"),
          eventTypes: [...WEBHOOK_EVENT_TYPES],
          projectIds: [other.id],
        })
      ).endpoint;
      // The editor's own endpoint must hear nothing about u's documents.
      const editorHook = (
        await createWebhookEndpoint({
          userId: editor.id,
          url: freshUrl("editor"),
          eventTypes: [...WEBHOOK_EVENT_TYPES],
        })
      ).endpoint;

      const { document } = await createDocument({
        author: { userId: u.id, kind: "human" },
        title: "Scope",
        markdown: "Scope text.",
        projectId: defaultProject,
      });
      await addMemberByHandle(u.id, document.id, editor.handle, "editor");
      const c = await createComment({
        author: { userId: editor.id, kind: "human" },
        documentId: document.id,
        body: "One",
      });
      await replyToComment({
        author: { userId: u.id, kind: "human" },
        commentId: c.id,
        body: "Two",
      });
      await resolveComment({
        userId: editor.id,
        kind: "human",
        commentId: c.id,
      });
      // Resolving again changes nothing and sends nothing.
      await resolveComment({
        userId: editor.id,
        kind: "human",
        commentId: c.id,
      });
      await flush();

      // flush() delivers the queued events concurrently, so the order they
      // finish in isn't defined (on a fast local Postgres two can land in the
      // same instant). What matters here is which events each endpoint got.
      const types = async (id: string) =>
        (await deliveriesFor(id)).map((d) => d.eventType).sort();
      expect(await types(all.id)).toEqual([
        "comment.created",
        "comment.replied",
        "comment.resolved",
      ]);
      expect(await types(resolvedOnly.id)).toEqual(["comment.resolved"]);
      expect(await types(scoped.id)).toEqual([]);
      expect(await types(editorHook.id)).toEqual([]);

      // A document in the scoped project reaches the scoped endpoint too.
      const { document: inScope } = await createDocument({
        author: { userId: u.id, kind: "human" },
        title: "In scope",
        markdown: "x",
        projectId: other.id,
      });
      await createComment({
        author: { userId: u.id, kind: "human" },
        documentId: inScope.id,
        body: "Three",
      });
      await flush();
      expect(await types(scoped.id)).toEqual(["comment.created"]);
    });

    it("limits an endpoint to several chosen projects, and reports them by name", async () => {
      const [u] = await newUsers("whmulti", 1);
      await grant(u.id, "pro");
      const first = await defaultProjectOf(u);
      const second = await createProject(u.id, "Second");
      const third = await createProject(u.id, "Third");
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl("multi"),
        eventTypes: ["comment.created"],
        projectIds: [first, second.id, second.id],
      });
      expect([...(endpoint.projectIds ?? [])].sort()).toEqual(
        [first, second.id].sort(),
      );
      const listed = (await listWebhookEndpoints(u.id)).find(
        (e) => e.id === endpoint.id,
      );
      expect(listed?.projectNames).toHaveLength(2);
      expect(listed?.projectNames).toContain("Second");

      const comment = async (projectId: string) => {
        const { document } = await createDocument({
          author: { userId: u.id, kind: "human" },
          title: "Doc",
          markdown: "x",
          projectId,
        });
        await createComment({
          author: { userId: u.id, kind: "human" },
          documentId: document.id,
          body: "hi",
        });
      };
      await comment(first);
      await comment(second.id);
      await comment(third.id);
      await flush();
      expect(await deliveriesFor(endpoint.id)).toHaveLength(2);

      // One bad id rejects the whole list; an empty list means every project.
      const stranger = await createProject(
        (await newUsers("whmulti2", 1))[0].id,
        "Not yours",
      );
      await expectToolError(
        createWebhookEndpoint({
          userId: u.id,
          url: freshUrl("multi-bad"),
          eventTypes: ["comment.created"],
          projectIds: [first, stranger.id],
        }),
        "not_found",
      );
      const everything = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl("multi-all"),
        eventTypes: ["comment.created"],
        projectIds: [],
      });
      expect(everything.endpoint.projectIds).toBeNull();
    });

    it("edits an endpoint's URL, events and projects, keeping its secret", async () => {
      const [u, other] = await newUsers("whedit", 2);
      await grant(u.id, "pro");
      await grant(other.id, "pro");
      const mine = await createProject(u.id, "Mine");
      const { endpoint, secret } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl("edit"),
        eventTypes: ["comment.created"],
      });
      await db
        .update(webhookEndpoints)
        .set({ lastDeliveryOk: false, consecutiveFailures: 3 })
        .where(eq(webhookEndpoints.id, endpoint.id));

      const moved = freshUrl("edit-moved");
      const updated = await updateWebhookEndpoint({
        userId: u.id,
        endpointId: endpoint.id,
        url: moved,
        eventTypes: ["comment.resolved", "comment.replied"],
        projectIds: [mine.id],
      });
      expect(updated.url).toBe(new URL(moved).toString());
      expect([...updated.eventTypes].sort()).toEqual([
        "comment.replied",
        "comment.resolved",
      ]);
      expect(updated.projectIds).toEqual([mine.id]);
      expect(updated.secret).toBe(secret);
      // A new URL starts the delivery history over.
      expect(updated.lastDeliveryOk).toBeNull();
      expect(updated.consecutiveFailures).toBe(0);

      // Same URL: the failure count is kept. Empty projects: every project.
      await db
        .update(webhookEndpoints)
        .set({ consecutiveFailures: 2 })
        .where(eq(webhookEndpoints.id, endpoint.id));
      const again = await updateWebhookEndpoint({
        userId: u.id,
        endpointId: endpoint.id,
        url: moved,
        eventTypes: ["comment.created"],
        projectIds: [],
      });
      expect(again.projectIds).toBeNull();
      expect(again.consecutiveFailures).toBe(2);

      await expectToolError(
        updateWebhookEndpoint({
          userId: other.id,
          endpointId: endpoint.id,
          url: moved,
          eventTypes: ["comment.created"],
        }),
        "not_found",
      );
      await expectToolError(
        updateWebhookEndpoint({
          userId: u.id,
          endpointId: endpoint.id,
          url: moved,
          eventTypes: [],
        }),
        "invalid_input",
      );
    });

    it("fires review events: requested, approved, and back in review after a revision", async () => {
      const [u, reviewer] = await newUsers("whrev", 2);
      await grant(u.id, "pro");
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["document.review_requested", "document.approved"],
      });
      const { document } = await createDocument({
        author: { userId: u.id, kind: "human" },
        title: "Review me",
        markdown: "v1",
      });
      await addMemberByHandle(u.id, document.id, reviewer.handle, "commenter");
      // Approvals off: revisions send nothing.
      await updateDocument({
        author: { userId: u.id, kind: "human" },
        documentId: document.id,
        markdown: "v2",
      });
      await flush();
      expect(await deliveriesFor(endpoint.id)).toHaveLength(0);

      await requestReview({
        requester: { userId: u.id, kind: "agent" },
        documentId: document.id,
      });
      await recordReviewDecision({
        reviewer: { userId: reviewer.id, kind: "human" },
        documentId: document.id,
        decision: "approved",
        note: "Good",
      });
      await updateDocument({
        author: { userId: u.id, kind: "agent" },
        documentId: document.id,
        markdown: "v3",
      });
      // Already in review: a further revision just moves the review along.
      await updateDocument({
        author: { userId: u.id, kind: "agent" },
        documentId: document.id,
        markdown: "v4",
      });
      await flush();

      const bodies = (await deliveriesFor(endpoint.id)).map(
        (d) => d.payload as Record<string, unknown>,
      );
      expect(bodies.map((b) => [b.type, b.revision, b.reason ?? null])).toEqual(
        [
          ["document.review_requested", 2, "requested"],
          ["document.approved", 2, null],
          ["document.review_requested", 3, "revised"],
        ],
      );
      expect(bodies[0]).toMatchObject({
        document_id: document.id,
        state: "in_review",
        author: `@${u.handle}`,
        author_kind: "agent",
      });
      expect(bodies[1]).toMatchObject({
        state: "approved",
        author: `@${reviewer.handle}`,
        author_kind: "human",
        note: "Good",
      });
    });
  });

  // -------------------------------------------------------------------------
  describe("failure email and auto-pause", () => {
    let u: TestUser;
    let projectId: string;

    beforeAll(async () => {
      [u] = await newUsers("whfail", 1);
      await grant(u.id, "pro");
      projectId = await defaultProjectOf(u);
    });

    const failureMails = () =>
      emailOutbox().filter((m) => m.kind === "webhook-failure");

    async function newEndpoint() {
      return (
        await createWebhookEndpoint({
          userId: u.id,
          url: freshUrl(),
          eventTypes: ["comment.created"],
        })
      ).endpoint;
    }

    // These need a key for send() to get as far as the outbox.
    const realKey = process.env.RESEND_API_KEY;
    beforeAll(() => {
      process.env.RESEND_API_KEY = "test-key";
    });
    afterAll(() => {
      if (realKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = realKey;
    });

    it("a first-ever failure emails once; further failures stay quiet", async () => {
      const e = await newEndpoint();
      respond = async () => ({ status: 503 });
      await fire(u.id, projectId);
      expect(failureMails()).toHaveLength(1);
      expect(failureMails()[0].to).toEqual([u.email]);
      expect(failureMails()[0].text).toContain(e.url);
      await fire(u.id, projectId);
      await fire(u.id, projectId);
      expect(failureMails()).toHaveLength(1);
      const row = await endpointRow(e.id);
      expect(row.lastDeliveryOk).toBe(false);
      expect(row.consecutiveFailures).toBe(3);
      expect(row.failureEmailedAt).not.toBeNull();
      await deleteWebhookEndpoint(u.id, e.id);
    });

    it("success then failure emails again: one email per outage", async () => {
      const e = await newEndpoint();
      await fire(u.id, projectId); // succeeds
      expect(failureMails()).toHaveLength(0);
      respond = async () => ({ status: 500 });
      await fire(u.id, projectId);
      await fire(u.id, projectId);
      expect(failureMails()).toHaveLength(1);
      respond = async () => ({ status: 200 });
      await fire(u.id, projectId);
      const healed = await endpointRow(e.id);
      expect(healed).toMatchObject({
        lastDeliveryOk: true,
        consecutiveFailures: 0,
        failureEmailedAt: null,
      });
      respond = async () => ({ status: 500 });
      await fire(u.id, projectId);
      await fire(u.id, projectId);
      expect(failureMails()).toHaveLength(2);
      await deleteWebhookEndpoint(u.id, e.id);
    });

    it("concurrent failures on a healthy endpoint still email once", async () => {
      const e = await newEndpoint();
      respond = async () => ({ status: 500 });
      for (let i = 0; i < 4; i++) {
        emitWebhookEvent({
          ownerId: u.id,
          projectId,
          type: "comment.created",
          payload: async () => ({ at: new Date().toISOString() }),
        });
      }
      await flush();
      expect(failureMails()).toHaveLength(1);
      expect((await endpointRow(e.id)).consecutiveFailures).toBe(4);
      await deleteWebhookEndpoint(u.id, e.id);
    });

    it(`pauses after ${AUTO_PAUSE_AFTER} failures in a row, skips it while paused, and resumes clean`, async () => {
      const e = await newEndpoint();
      respond = async () => ({ status: 500 });
      for (let i = 1; i < AUTO_PAUSE_AFTER; i++) await fire(u.id, projectId);
      expect((await endpointRow(e.id)).pausedAt).toBeNull();
      await fire(u.id, projectId);
      const paused = await endpointRow(e.id);
      expect(paused.pausedReason).toBe("failures");
      expect(paused.consecutiveFailures).toBe(AUTO_PAUSE_AFTER);
      expect(failureMails()).toHaveLength(1);

      sent.length = 0;
      await fire(u.id, projectId);
      expect(sent).toHaveLength(0);
      expect(await deliveriesFor(e.id)).toHaveLength(AUTO_PAUSE_AFTER);

      await resumeWebhookEndpoint(u.id, e.id);
      expect((await endpointRow(e.id)).consecutiveFailures).toBe(0);
      respond = async () => ({ status: 200 });
      await fire(u.id, projectId);
      expect(sent).toHaveLength(1);
      expect((await endpointRow(e.id)).lastDeliveryOk).toBe(true);
      await deleteWebhookEndpoint(u.id, e.id);
    });

    it("an endpoint paused by its owner receives nothing until resumed", async () => {
      const e = await newEndpoint();
      await pauseWebhookEndpoint(u.id, e.id);
      await fire(u.id, projectId);
      expect(sent).toHaveLength(0);
      expect(await deliveriesFor(e.id)).toHaveLength(0);
      await resumeWebhookEndpoint(u.id, e.id);
      await fire(u.id, projectId);
      expect(sent).toHaveLength(1);
      await deleteWebhookEndpoint(u.id, e.id);
    });
  });

  // -------------------------------------------------------------------------
  describe("the deliveries page lookup", () => {
    it("returns one endpoint's deliveries newest first, and nothing for anyone else or a bad id", async () => {
      const [u, other] = await newUsers("whdel", 2);
      await grant(u.id, "pro");
      await grant(other.id, "pro");
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      const { endpoint: second } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });

      // No deliveries yet: the endpoint is still found, with an empty list.
      const fresh = must(await getWebhookEndpointDeliveries(u.id, endpoint.id));
      expect(fresh.endpoint.id).toBe(endpoint.id);
      expect(fresh.deliveries).toEqual([]);
      expect([fresh.total, fresh.failed, fresh.page, fresh.pageCount]).toEqual([
        0, 0, 1, 1,
      ]);

      const projectId = await defaultProjectOf(u);
      for (const outcome of [200, 500, "throw"] as const) {
        respond = async () => {
          if (outcome === "throw") throw new Error("connection refused");
          return { status: outcome };
        };
        await fire(u.id, projectId);
      }

      const got = must(await getWebhookEndpointDeliveries(u.id, endpoint.id));
      expect(got.deliveries).toHaveLength(3);
      // Newest first: the transport failure was the last attempt.
      expect(got.deliveries.map((d) => [d.status, d.responseCode])).toEqual([
        ["failed", null],
        ["failed", 500],
        ["succeeded", 200],
      ]);
      expect(got.deliveries[0].error).toBe("connection refused");
      expect(got.deliveries[2].durationMs).not.toBeNull();
      expect(got.deliveries[2].payload).toBeTruthy();
      expect(got.endpoint.url).toBe(endpoint.url);
      expect(got.endpoint.projectNames).toEqual([]);
      expect([got.total, got.failed]).toEqual([3, 2]);

      // The sibling endpoint got its own deliveries, not this one's.
      const sibling = must(await getWebhookEndpointDeliveries(u.id, second.id));
      expect(sibling.deliveries.every((d) => d.endpointId === second.id)).toBe(
        true,
      );

      // Someone else's endpoint, a made-up id and junk are all just "not found".
      expect(await getWebhookEndpointDeliveries(other.id, endpoint.id)).toBe(
        null,
      );
      expect(
        await getWebhookEndpointDeliveries(
          u.id,
          "00000000-0000-4000-8000-000000000000",
        ),
      ).toBe(null);
      expect(await getWebhookEndpointDeliveries(u.id, "not-a-uuid")).toBe(null);

      // The settings list no longer loads deliveries when told not to.
      const listed = await listWebhookEndpoints(u.id, { deliveries: 0 });
      expect(listed.every((e) => e.deliveries.length === 0)).toBe(true);
      await deleteWebhookEndpoint(u.id, endpoint.id);
      await deleteWebhookEndpoint(u.id, second.id);
    });

    it("keeps only the newest 100 attempts", async () => {
      const [u] = await newUsers("whkeep", 1);
      await grant(u.id, "pro");
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      // 99 older attempts in one insert; three real events then take it to 102.
      const old = Date.now() - 3_600_000;
      await db.insert(webhookDeliveries).values(
        Array.from({ length: 99 }, (_, i) => ({
          endpointId: endpoint.id,
          eventId: randomUUID(),
          eventType: "comment.created",
          payload: { n: i },
          status: "succeeded",
          responseCode: 200,
          attemptedAt: new Date(old + i * 1000),
        })),
      );
      const projectId = await defaultProjectOf(u);
      for (let i = 0; i < 3; i++) await fire(u.id, projectId);
      const got = must(await getWebhookEndpointDeliveries(u.id, endpoint.id));
      expect(got.total).toBe(100);
      expect(got.pageCount).toBe(5);
      // Every one of the 100 is reachable, 20 to a page, none repeated.
      const seen: string[] = [];
      for (let n = 1; n <= got.pageCount; n++) {
        const pg = must(
          await getWebhookEndpointDeliveries(u.id, endpoint.id, { page: n }),
        );
        expect(pg.deliveries).toHaveLength(20);
        seen.push(...pg.deliveries.map((d) => d.id));
      }
      expect(new Set(seen).size).toBe(100);
      // The three new attempts are on top; the two oldest seeded ones are gone.
      expect(
        got.deliveries
          .slice(0, 3)
          .every((d) => d.attemptedAt.getTime() > old + 99_000),
      ).toBe(true);
      expect(
        got.deliveries.some((d) => (d.payload as { n?: number }).n === 0),
      ).toBe(false);
      await deleteWebhookEndpoint(u.id, endpoint.id);
    });
  });

  describe("paging deliveries in the database", () => {
    it("pages newest first with stable, non-overlapping pages and totals counted in SQL", async () => {
      const [u] = await newUsers("whpage", 1);
      await grant(u.id, "pro");
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      // Seven attempts, minute apart, oldest first; every third one failed.
      // Two share a timestamp, so ordering has to tie-break on something stable.
      const base = Date.now() - 3_600_000;
      const rows = Array.from({ length: 7 }, (_, i) => ({
        endpointId: endpoint.id,
        eventId: randomUUID(),
        eventType: "comment.created",
        payload: { n: i },
        status: i % 3 === 2 ? "failed" : "succeeded",
        responseCode: i % 3 === 2 ? 500 : 200,
        attemptedAt: new Date(base + Math.min(i, 5) * 60_000),
      }));
      await db.insert(webhookDeliveries).values(rows);

      const opts = { pageSize: 3 };
      const p1 = must(
        await getWebhookEndpointDeliveries(u.id, endpoint.id, {
          ...opts,
          page: 1,
        }),
      );
      const p2 = must(
        await getWebhookEndpointDeliveries(u.id, endpoint.id, {
          ...opts,
          page: 2,
        }),
      );
      const p3 = must(
        await getWebhookEndpointDeliveries(u.id, endpoint.id, {
          ...opts,
          page: 3,
        }),
      );

      // 7 attempts, 2 failed (i = 2 and 5), 3 per page: 3 + 3 + 1.
      for (const pg of [p1, p2, p3]) {
        expect([pg.total, pg.failed, pg.pageSize, pg.pageCount]).toEqual([
          7, 2, 3, 3,
        ]);
      }
      expect([p1, p2, p3].map((pg) => pg.deliveries.length)).toEqual([3, 3, 1]);
      expect([p1.page, p2.page, p3.page]).toEqual([1, 2, 3]);

      // Newest first across the pages, and nothing seen twice.
      const all = [...p1.deliveries, ...p2.deliveries, ...p3.deliveries];
      expect(new Set(all.map((d) => d.id)).size).toBe(7);
      const times = all.map((d) => d.attemptedAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
      // Page 1 holds the newest attempts (the oldest, n = 0, is on the last page).
      expect((p3.deliveries[0].payload as { n: number }).n).toBe(0);

      // Out-of-range and nonsense pages clamp instead of failing or going empty.
      const past = must(
        await getWebhookEndpointDeliveries(u.id, endpoint.id, {
          ...opts,
          page: 99,
        }),
      );
      expect([past.page, past.deliveries.length]).toEqual([3, 1]);
      for (const bad of [0, -4, Number.NaN]) {
        const pg = must(
          await getWebhookEndpointDeliveries(u.id, endpoint.id, {
            ...opts,
            page: bad,
          }),
        );
        expect(pg.page).toBe(1);
        expect(pg.deliveries).toHaveLength(3);
      }

      // Page size above the row count: one page, everything on it.
      const one = must(
        await getWebhookEndpointDeliveries(u.id, endpoint.id, { pageSize: 50 }),
      );
      expect([one.pageCount, one.deliveries.length]).toEqual([1, 7]);

      // Counts and pages never leak another endpoint's attempts.
      const { endpoint: other } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      const empty = must(await getWebhookEndpointDeliveries(u.id, other.id));
      expect([empty.total, empty.failed, empty.deliveries.length]).toEqual([
        0, 0, 0,
      ]);
      await deleteWebhookEndpoint(u.id, endpoint.id);
      await deleteWebhookEndpoint(u.id, other.id);
    });
  });

  describe("filtering deliveries in the database", () => {
    it("filters by result and event type, counts and pages the filtered set, and ignores junk filters", async () => {
      const [u] = await newUsers("whfilt", 1);
      await grant(u.id, "pro");
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created", "comment.resolved"],
      });
      const { endpoint: sibling } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      // 10 attempts on the endpoint: created x6 (2 failed), resolved x4 (3 failed).
      const base = Date.now() - 3_600_000;
      const plan: [string, "succeeded" | "failed"][] = [
        ["comment.created", "succeeded"],
        ["comment.created", "failed"],
        ["comment.created", "succeeded"],
        ["comment.created", "succeeded"],
        ["comment.created", "failed"],
        ["comment.created", "succeeded"],
        ["comment.resolved", "failed"],
        ["comment.resolved", "succeeded"],
        ["comment.resolved", "failed"],
        ["comment.resolved", "failed"],
      ];
      const row = (
        endpointId: string,
        [eventType, status]: [string, string],
        i: number,
      ) => ({
        endpointId,
        eventId: randomUUID(),
        eventType,
        payload: { i },
        status,
        responseCode: status === "failed" ? 500 : 200,
        attemptedAt: new Date(base + i * 60_000),
      });
      await db.insert(webhookDeliveries).values([
        ...plan.map((p, i) => row(endpoint.id, p, i)),
        // Same shape on another endpoint: must never show up or be counted.
        ...plan.map((p, i) => row(sibling.id, p, i)),
      ]);
      const get = (o: Parameters<typeof getWebhookEndpointDeliveries>[2]) =>
        getWebhookEndpointDeliveries(u.id, endpoint.id, o).then(must);

      const everything = await get({});
      expect([everything.total, everything.failed, everything.overall]).toEqual(
        [10, 5, 10],
      );
      expect(everything.filters).toEqual({});

      // Result only.
      const failed = await get({ status: "failed" });
      expect([failed.total, failed.failed, failed.overall]).toEqual([5, 5, 10]);
      expect(failed.deliveries.every((d) => d.status === "failed")).toBe(true);
      const ok = await get({ status: "succeeded" });
      expect([ok.total, ok.failed]).toEqual([5, 0]);

      // Event only.
      const resolved = await get({ eventType: "comment.resolved" });
      expect([resolved.total, resolved.failed, resolved.overall]).toEqual([
        4, 3, 10,
      ]);
      expect(
        resolved.deliveries.every((d) => d.eventType === "comment.resolved"),
      ).toBe(true);

      // Both together.
      const both = await get({
        status: "failed",
        eventType: "comment.created",
      });
      expect([both.total, both.failed]).toEqual([2, 2]);
      expect(both.filters).toEqual({
        status: "failed",
        eventType: "comment.created",
      });

      // Paging works on the filtered set: 5 failed, 2 to a page, newest first.
      const pages = [];
      for (const n of [1, 2, 3]) {
        pages.push(await get({ status: "failed", pageSize: 2, page: n }));
      }
      expect(pages.map((pg) => pg.deliveries.length)).toEqual([2, 2, 1]);
      expect(pages.map((pg) => pg.pageCount)).toEqual([3, 3, 3]);
      const ids = pages.flatMap((pg) => pg.deliveries.map((d) => d.id));
      expect(new Set(ids).size).toBe(5);
      const times = pages
        .flatMap((pg) => pg.deliveries)
        .map((d) => d.attemptedAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
      // A page past the end of the filtered set clamps to its last page.
      expect((await get({ status: "failed", pageSize: 2, page: 9 })).page).toBe(
        3,
      );

      // A filter that matches nothing: empty page, but the endpoint still has history.
      const none = await get({
        status: "succeeded",
        eventType: "document.approved",
      });
      expect([none.total, none.overall, none.page, none.pageCount]).toEqual([
        0, 10, 1, 1,
      ]);
      expect(none.deliveries).toEqual([]);

      // Junk values are dropped, not turned into an error or an empty list.
      const junk = await get({ status: "bogus", eventType: "nope.nope" });
      expect(junk.filters).toEqual({});
      expect(junk.total).toBe(10);
      // A SQL-looking value is just an unknown value.
      const inj = await get({ status: "failed' or '1'='1" });
      expect(inj.filters).toEqual({});

      // Filters never cross endpoints, owners or ids.
      const mine = must(
        await getWebhookEndpointDeliveries(u.id, sibling.id, {
          status: "failed",
        }),
      );
      expect(mine.total).toBe(5);
      expect(mine.deliveries.every((d) => d.endpointId === sibling.id)).toBe(
        true,
      );
      await deleteWebhookEndpoint(u.id, endpoint.id);
      await deleteWebhookEndpoint(u.id, sibling.id);
    });
  });

  describe("ownership", () => {
    it("only the owner can see, pause, resume or delete an endpoint", async () => {
      const [u, other] = await newUsers("whown", 2);
      await grant(u.id, "pro");
      await grant(other.id, "pro");
      const { endpoint } = await createWebhookEndpoint({
        userId: u.id,
        url: freshUrl(),
        eventTypes: ["comment.created"],
      });
      for (const act of [
        pauseWebhookEndpoint,
        resumeWebhookEndpoint,
        deleteWebhookEndpoint,
      ]) {
        await expectToolError(act(other.id, endpoint.id), "not_found");
      }
      expect(await listWebhookEndpoints(other.id)).toHaveLength(0);
      const mine = await listWebhookEndpoints(u.id);
      expect(mine.map((e) => e.id)).toEqual([endpoint.id]);
    });
  });
});
