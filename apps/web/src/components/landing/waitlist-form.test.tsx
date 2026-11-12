import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiClientError, type ApiClient } from "@/lib/api";
import { WaitlistForm, readUtm, toWaitlistBody } from "./waitlist-form";

function fakeClient(impl: ApiClient["joinWaitlist"]) {
  return { joinWaitlist: vi.fn(impl) } as unknown as ApiClient & { joinWaitlist: ReturnType<typeof vi.fn> };
}

describe("waitlist helpers", () => {
  it("reads utm params", () => {
    expect(readUtm("?utm_source=hn&utm_campaign=launch&x=1")).toEqual({ utmSource: "hn", utmCampaign: "launch" });
    expect(readUtm("")).toEqual({ utmSource: undefined, utmCampaign: undefined });
  });

  it("turns empty optional fields into undefined", () => {
    const body = toWaitlistBody({ email: " a@b.co ", name: "", useCase: " ", macChip: "", macRam: "", consent: true }, "dev-ok", {});
    expect(body).toEqual({
      email: "a@b.co",
      name: undefined,
      useCase: undefined,
      macChip: undefined,
      macRam: undefined,
      consent: true,
      turnstileToken: "dev-ok",
    });
  });
});

describe("WaitlistForm", () => {
  it("shows validation errors and does not submit when required fields are missing", async () => {
    const client = fakeClient(async () => ({ ok: true as const }));
    render(<WaitlistForm client={client} />);
    await userEvent.click(screen.getByRole("button", { name: /join the waitlist/i }));
    expect(screen.getByText("Enter a valid email address.")).toBeInTheDocument();
    expect(screen.getByText(/please agree/i)).toBeInTheDocument();
    expect(screen.getByText(/verify you're human/i, { selector: "p" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^email/i)).toHaveAttribute("aria-invalid", "true");
    expect(client.joinWaitlist).not.toHaveBeenCalled();
  });

  it("submits a valid form with utm params and shows the success state", async () => {
    window.history.replaceState(null, "", "/?utm_source=twitter&utm_campaign=beta");
    let resolve!: (v: { ok: true }) => void;
    const client = fakeClient(() => new Promise((r) => (resolve = r)));
    render(<WaitlistForm client={client} />);
    await userEvent.type(screen.getByLabelText(/^email/i), "ada@example.com");
    await userEvent.type(screen.getByLabelText(/^name/i), "Ada");
    await userEvent.selectOptions(screen.getByLabelText(/memory/i), "16");
    await userEvent.click(screen.getByLabelText(/i agree/i));
    await userEvent.click(screen.getByLabelText(/verify you're human/i));
    await userEvent.click(screen.getByRole("button", { name: /join the waitlist/i }));

    expect(screen.getByRole("button", { name: /joining/i })).toBeDisabled();
    expect(client.joinWaitlist).toHaveBeenCalledWith({
      email: "ada@example.com",
      name: "Ada",
      macRam: "16",
      consent: true,
      turnstileToken: "dev-ok",
      utmSource: "twitter",
      utmCampaign: "beta",
    });
    resolve({ ok: true });
    expect(await screen.findByText("Check your inbox to confirm")).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });

  it("shows the API error message on failure", async () => {
    const client = fakeClient(async () => {
      throw new ApiClientError(429, "rate_limited", "Too many sign-ups from this address. Try again later.");
    });
    render(<WaitlistForm client={client} />);
    await userEvent.type(screen.getByLabelText(/^email/i), "ada@example.com");
    await userEvent.click(screen.getByLabelText(/i agree/i));
    await userEvent.click(screen.getByLabelText(/verify you're human/i));
    await userEvent.click(screen.getByRole("button", { name: /join the waitlist/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many sign-ups");
    expect(screen.getByRole("button", { name: /join the waitlist/i })).toBeEnabled();
  });
});
