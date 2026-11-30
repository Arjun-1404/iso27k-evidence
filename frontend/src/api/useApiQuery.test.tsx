import { describe, it, expect } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "./client";
import { useApiQuery } from "./useApiQuery";

/** A request the test settles by hand, so the moment between "asked" and "answered" can be looked at. */
function deferred<T>() {
  let resolve!: (v: T) => void; let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function Probe({ requests }: { requests: Record<"a" | "b", ReturnType<typeof deferred<string>>> }) {
  const [who, setWho] = useState("a");
  const q = useApiQuery(() => requests[who as "a" | "b"].promise, [who]);
  return (
    <div>
      <div data-testid="data">{q.data ?? "nothing"}</div>
      <div data-testid="error">{q.error ?? ""}</div>
      <div data-testid="loading">{String(q.loading)}</div>
      <button onClick={() => setWho("b")}>switch</button>
      <button onClick={() => q.refetch()}>again</button>
    </div>
  );
}

describe("useApiQuery: what is on screen while the question changes", () => {
  it("drops the old answer at once when the question changes, so a failure for the new one cannot leave the old one under the new name", async () => {
    const requests = { a: deferred<string>(), b: deferred<string>() };
    render(<Probe requests={requests} />);
    requests.a.resolve("answer for A");
    await waitFor(() => expect(screen.getByTestId("data")).toHaveTextContent("answer for A"));
    await userEvent.click(screen.getByRole("button", { name: "switch" }));
    expect(screen.getByTestId("data")).toHaveTextContent("nothing"); // gone before B has answered
    requests.b.reject(new ApiError("That client could not be opened.", 403, "FORBIDDEN"));
    await waitFor(() => expect(screen.getByTestId("error")).toHaveTextContent("That client could not be opened."));
    expect(screen.getByTestId("data")).toHaveTextContent("nothing");
  });

  it("a plain refetch keeps what is shown until the new answer arrives (no flicker to empty)", async () => {
    let n = 0; const first = deferred<string>(); const second = deferred<string>();
    function Again() {
      const q = useApiQuery(() => (n++ === 0 ? first.promise : second.promise), []);
      return <div><div data-testid="data">{q.data ?? "nothing"}</div><button onClick={() => q.refetch()}>again</button></div>;
    }
    render(<Again />);
    first.resolve("one");
    await waitFor(() => expect(screen.getByTestId("data")).toHaveTextContent("one"));
    await userEvent.click(screen.getByRole("button", { name: "again" }));
    expect(screen.getByTestId("data")).toHaveTextContent("one");
    second.resolve("two");
    await waitFor(() => expect(screen.getByTestId("data")).toHaveTextContent("two"));
  });

  it("ignores a slow answer for a question that has since been replaced", async () => {
    const requests = { a: deferred<string>(), b: deferred<string>() };
    render(<Probe requests={requests} />);
    await userEvent.click(screen.getByRole("button", { name: "switch" }));
    requests.b.resolve("answer for B");
    await waitFor(() => expect(screen.getByTestId("data")).toHaveTextContent("answer for B"));
    requests.a.resolve("late answer for A");
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("data")).toHaveTextContent("answer for B");
  });
});
