import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackServer } from "./analytics";

describe("trackServer", () => {
  const fetchMock = vi.fn(async () => new Response("{}"));

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does nothing until both GA variables are set", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    vi.stubEnv("GA_API_SECRET", "");
    trackServer("document_published");
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts an anonymous event with a fresh client id each time", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    vi.stubEnv("GA_API_SECRET", "s3cret");
    trackServer("document_published", { author_kind: "agent" });
    trackServer("document_published", { author_kind: "agent" });
    await new Promise((r) => setTimeout(r, 10));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain("/mp/collect");
    expect(url).toContain("measurement_id=G-TEST");
    const body = JSON.parse(String(init.body));
    expect(body.events[0].name).toBe("document_published");
    expect(body.events[0].params.author_kind).toBe("agent");
    expect(body.events[0].params.source).toBe("server");

    const other = JSON.parse(
      String(
        (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body,
      ),
    );
    expect(other.client_id).not.toBe(body.client_id);
  });

  it("never throws when GA is unreachable", async () => {
    vi.stubEnv("NEXT_PUBLIC_GA_MEASUREMENT_ID", "G-TEST");
    vi.stubEnv("GA_API_SECRET", "s3cret");
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(() => trackServer("project_created")).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });
});
