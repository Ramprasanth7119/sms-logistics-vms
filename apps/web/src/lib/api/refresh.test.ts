import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onTokens, REFRESH_RETRY_MS, refreshSession, refreshWasUnreachable } from "./client";

const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("refreshSession", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the session through 502s: retries after 1, 2, 5 and 10 s, then gives up quietly", async () => {
    fetchMock.mockImplementation(async () => answer(502));
    const heard = vi.fn();
    const off = onTokens(heard);
    const done = refreshSession();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const [i, wait] of REFRESH_RETRY_MS.entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(fetchMock).toHaveBeenCalledTimes(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(i + 2);
    }
    await expect(done).resolves.toBeNull();
    expect(refreshWasUnreachable()).toBe(true);
    expect(heard).not.toHaveBeenCalled();
    off();
  });

  it("a network error is retried like a 5xx, and a later success is announced", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(answer(200, { accessToken: "t", me: null }));
    const heard = vi.fn();
    const off = onTokens(heard);
    const done = refreshSession();
    await vi.advanceTimersByTimeAsync(REFRESH_RETRY_MS[0]);
    await expect(done).resolves.toMatchObject({ accessToken: "t" });
    expect(refreshWasUnreachable()).toBe(false);
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "t" }));
    off();
  });

  it("a 401 ends the session at once: listeners hear null, no retry", async () => {
    fetchMock.mockResolvedValue(answer(401));
    const heard = vi.fn();
    const off = onTokens(heard);
    await expect(refreshSession()).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(null);
    expect(refreshWasUnreachable()).toBe(false);
    off();
  });

  it("concurrent callers share one refresh", async () => {
    fetchMock.mockResolvedValue(answer(200, { accessToken: "t", me: null }));
    await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
