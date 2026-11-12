import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { customerDetailFixture, customerPageFixture, leadPageFixture, outboxFixture, statsFixture } from "@/test/fixtures";
import { CustomerDetailView } from "./customer-detail";
import { CustomersView } from "./customers";
import { DashboardView, statCards } from "./dashboard";
import { LeadsView } from "./leads";
import { OutboxView } from "./outbox";

const nav = vi.hoisted(() => ({ replace: vi.fn(), search: "" , pathname: "/admin/leads" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.replace, prefetch: vi.fn() }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

beforeEach(() => {
  nav.replace.mockReset();
  nav.search = "";
});

describe("Dashboard", () => {
  it("maps stats to cards with filter links", () => {
    const cards = statCards(statsFixture);
    expect(cards.find((c) => c.label === "MRR")?.value).toBe("$2,480.00");
    expect(cards.find((c) => c.label === "Active trials")?.href).toBe("/admin/customers?filter=trialing");
    expect(cards.find((c) => c.label === "Trials ending in 48h")?.tone).toBe("warn");
    expect(cards.find((c) => c.label === "Leads today")?.href).toBe("/admin/leads?since=today");
    expect(cards.find((c) => c.label === "Leads this week")?.href).toBe("/admin/leads?since=week");
  });

  it("renders stat cards from the API", async () => {
    vi.spyOn(api, "stats").mockResolvedValue(statsFixture);
    render(<DashboardView />);
    expect(screen.getByText(/loading stats/i)).toBeInTheDocument();
    expect(await screen.findByText("$2,480.00")).toBeInTheDocument();
    expect(screen.getByText("62%")).toBeInTheDocument();
    expect(screen.getByText("700 local · 260 BYOK")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /paid users/i })).toHaveAttribute("href", "/admin/customers?filter=paid");
    // 30-day small multiples + table view
    expect(screen.getByText("Leads per day")).toBeInTheDocument();
    expect(screen.getByText("Tasks per day")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: /daily leads and tasks/i });
    expect(within(table).getAllByRole("row")).toHaveLength(31);
    expect(within(table).getByText("2026-11-07")).toBeInTheDocument();
  });

  it("shows an error state with retry", async () => {
    const spy = vi.spyOn(api, "stats").mockRejectedValueOnce(new Error("API down")).mockResolvedValueOnce(statsFixture);
    render(<DashboardView />);
    expect(await screen.findByText("API down")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("$2,480.00")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("Leads", () => {
  it("loads with URL filters, selects rows and invites after confirming in-page", async () => {
    nav.search = "status=confirmed&page=1";
    const leads = vi.spyOn(api, "leads").mockResolvedValue(leadPageFixture);
    const invite = vi.spyOn(api, "invite").mockResolvedValue({ invited: [leadPageFixture.items[0]] });
    render(<LeadsView />);
    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();
    expect(leads).toHaveBeenCalledWith({ page: 1, pageSize: 25, q: undefined, status: "confirmed", macRam: undefined });

    await userEvent.click(screen.getByLabelText("Select ada@example.com"));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Invite selected" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/invite 1 selected lead\?/i)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Send invites" }));
    expect(invite).toHaveBeenCalledWith({ leadIds: ["lead_1"] });
    expect(await screen.findByText("Invited 1 lead.")).toBeInTheDocument();
  });

  it("sends ?since= and shows a removable chip", async () => {
    nav.search = "since=today&status=pending";
    const leads = vi.spyOn(api, "leads").mockResolvedValue(leadPageFixture);
    render(<LeadsView />);
    await screen.findByText("ada@example.com");
    expect(leads).toHaveBeenCalledWith(expect.objectContaining({ since: "today", status: "pending" }));
    expect(screen.getByText("Signed up today")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove filter: Signed up today" }));
    expect(nav.replace).toHaveBeenCalledWith("/admin/leads?status=pending");
  });

  it("shows no chip without ?since=", async () => {
    vi.spyOn(api, "leads").mockResolvedValue(leadPageFixture);
    render(<LeadsView />);
    await screen.findByText("ada@example.com");
    expect(screen.queryByRole("button", { name: /remove filter/i })).not.toBeInTheDocument();
  });

  it("updates the URL when a filter changes", async () => {
    vi.spyOn(api, "leads").mockResolvedValue(leadPageFixture);
    render(<LeadsView />);
    await screen.findByText("ada@example.com");
    await userEvent.selectOptions(screen.getByLabelText("RAM"), "16");
    expect(nav.replace).toHaveBeenCalledWith("/admin/leads?macRam=16");
  });

  it("only offers resend confirmation for pending leads", async () => {
    vi.spyOn(api, "leads").mockResolvedValue(leadPageFixture);
    const resend = vi.spyOn(api, "resendConfirmation").mockResolvedValue({ ok: true });
    render(<LeadsView />);
    await screen.findByText("ada@example.com");
    await userEvent.click(screen.getByLabelText("Select all on this page"));
    await userEvent.click(screen.getByRole("button", { name: "Resend confirmation (1)" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Resend" }));
    await waitFor(() => expect(resend).toHaveBeenCalledWith("lead_2"));
    expect(resend).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state", async () => {
    vi.spyOn(api, "leads").mockResolvedValue({ ...leadPageFixture, items: [], total: 0 });
    render(<LeadsView />);
    expect(await screen.findByText("No leads found")).toBeInTheDocument();
  });
});

describe("Customers", () => {
  it("renders the table and switches filter tabs", async () => {
    nav.pathname = "/admin/customers";
    vi.spyOn(api, "customers").mockResolvedValue(customerPageFixture);
    render(<CustomersView />);
    expect(await screen.findByRole("link", { name: "linus@example.com" })).toHaveAttribute("href", "/admin/customers/user_1");
    expect(screen.getByText("1d")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Ending soon" }));
    expect(nav.replace).toHaveBeenCalledWith("/admin/customers?filter=ending_soon");
    nav.pathname = "/admin/leads";
  });
});

describe("Customer detail", () => {
  it("renders sections and runs an action with reason through a confirm dialog", async () => {
    vi.spyOn(api, "customer").mockResolvedValue(customerDetailFixture);
    const action = vi.spyOn(api, "customerAction").mockResolvedValue({
      ...customerDetailFixture,
      customer: { ...customerDetailFixture.customer, trialExtendedDays: 3 },
    });
    render(<CustomerDetailView userId="user_1" />);
    expect(await screen.findByRole("heading", { name: "linus@example.com" })).toBeInTheDocument();
    expect(screen.getByText("Asked about Intel support")).toBeInTheDocument();
    expect(screen.getByText("Devices (1)")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /daily tasks/i })).toBeInTheDocument();

    // Missing reason is caught before any dialog
    await userEvent.click(screen.getByRole("button", { name: "Extend trial…" }));
    expect(screen.getByText(/enter a reason/i)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText(/^days/i));
    await userEvent.type(screen.getByLabelText(/^days/i), "3");
    await userEvent.type(screen.getByLabelText(/^reason/i), "Support request");
    await userEvent.click(screen.getByRole("button", { name: "Extend trial…" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Extend the trial by 3 days.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Extend trial" }));
    expect(action).toHaveBeenCalledWith("user_1", { action: "extend_trial", days: 3, reason: "Support request" });
    expect(await screen.findByText("Extend trial: done.")).toBeInTheDocument();
    expect(screen.getByText("3 days")).toBeInTheDocument();
  });

  it("does not resubmit a stale action after the status changes (suspend → unsuspend)", async () => {
    vi.spyOn(api, "customer").mockResolvedValue(customerDetailFixture);
    const suspended = { ...customerDetailFixture, customer: { ...customerDetailFixture.customer, status: "suspended" as const } };
    const action = vi.spyOn(api, "customerAction").mockResolvedValue(suspended);
    render(<CustomerDetailView userId="user_1" />);
    await userEvent.selectOptions(await screen.findByLabelText("Action"), "suspend");
    await userEvent.type(screen.getByLabelText(/^reason/i), "Abuse report");
    await userEvent.click(screen.getByRole("button", { name: "Suspend account…" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend account" }));
    await screen.findByText("Suspend account: done.");

    await userEvent.type(screen.getByLabelText(/^reason/i), "Next action");
    expect(screen.queryByRole("button", { name: "Suspend account…" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Extend trial…" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Extend trial" }));
    expect(action).toHaveBeenCalledTimes(2);
    expect(action.mock.calls[1][1].action).toBe("extend_trial");
  });

  it("requires typing the email before deleting", async () => {
    vi.spyOn(api, "customer").mockResolvedValue(customerDetailFixture);
    const action = vi.spyOn(api, "customerAction").mockResolvedValue(customerDetailFixture);
    render(<CustomerDetailView userId="user_1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete account…" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Delete permanently" });
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("Confirm email"), "linus@example.com");
    await userEvent.type(within(dialog).getByLabelText("Reason"), "User request");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    expect(action).toHaveBeenCalledWith("user_1", { action: "delete", confirmEmail: "linus@example.com", reason: "User request" });
  });

  it("shows an error state when the customer can't be loaded", async () => {
    vi.spyOn(api, "customer").mockRejectedValue(new Error("Customer not found"));
    render(<CustomerDetailView userId="nope" />);
    expect(await screen.findByText("Customer not found")).toBeInTheDocument();
  });
});

describe("Dev outbox", () => {
  it("lists emails with clickable links", async () => {
    vi.spyOn(api, "outbox").mockResolvedValue(outboxFixture);
    render(<OutboxView />);
    expect(await screen.findByRole("link", { name: "http://localhost:3000/confirm?token=abc" })).toHaveAttribute(
      "href",
      "http://localhost:3000/confirm?token=abc",
    );
  });
});

describe("niceMax", () => {
  it("rounds up to a nearby round number", async () => {
    const { niceMax } = await import("./daily-charts");
    expect(niceMax(0)).toBe(1);
    expect(niceMax(3)).toBe(3);
    expect(niceMax(17)).toBe(20);
    expect(niceMax(1024)).toBe(1200);
    expect(niceMax(2000)).toBe(2000);
  });
});
