import { beforeEach, describe, expect, it, vi } from "vitest";

const { supabaseState } = vi.hoisted(() => ({
  supabaseState: {
    current: null as any,
  },
}));

vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return supabaseState.current;
  },
}));

import {
  assignEventTeam,
  getBookingEventAssignments,
  getEventRoster,
  saveAdditionalEventTeamMember,
  saveEventPosition,
  setEventTeamActive,
} from "./event-assignment";

import { eventPositionRoles, eventRoles } from "@/types/services";

function createQuery(data: unknown = [], error: unknown = null) {
  const result = { data, error };

  const query: any = {
    select: vi.fn(),
    order: vi.fn(),
    update: vi.fn(),
    eq: vi.fn(),
    single: vi.fn(),
    in: vi.fn(),
    abortSignal: vi.fn(),

    then: (resolve: any, reject: any) =>
      Promise.resolve(result).then(resolve, reject),
  };

  query.select.mockReturnValue(query);
  query.order.mockReturnValue(query);
  query.update.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.in.mockReturnValue(query);
  query.abortSignal.mockReturnValue(query);

  query.single.mockResolvedValue(result);

  return query;
}

describe("Event assignment service tests", () => {
  let from: ReturnType<typeof vi.fn>;
  let rpc: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    from = vi.fn();
    rpc = vi.fn();

    supabaseState.current = {
      from,
      rpc,
    };
  });

  // -----------------------------------------
  // SUPABASE CONNECTION
  // -----------------------------------------

  it("throws an error when Supabase is unavailable", async () => {
    supabaseState.current = null;

    await expect(getEventRoster()).rejects.toThrow("Supabase is unavailable.");

    await expect(saveEventPosition("person-1", "Alex", true)).rejects.toThrow(
      "Supabase is unavailable.",
    );

    await expect(setEventTeamActive("team-1", true)).rejects.toThrow(
      "Supabase is unavailable.",
    );

    await expect(assignEventTeam("booking-1", "team-1")).rejects.toThrow(
      "Supabase is unavailable.",
    );

    await expect(getBookingEventAssignments([], undefined)).rejects.toThrow(
      "Supabase is unavailable.",
    );
  });

  // -----------------------------------------
  // GET EVENT ROSTER
  // -----------------------------------------

  it("gets event teams, personnel, and team members", async () => {
    const teams = [{ id: "team-1", name: "Event Team 1", is_active: true }];

    const people = [{ id: "person-1", display_name: "Alex", is_active: true }];

    const members = [
      {
        team_id: "team-1",
        person_id: "person-1",
        role: "photographer",
      },
    ];

    from
      .mockReturnValueOnce(createQuery(teams))
      .mockReturnValueOnce(createQuery(people))
      .mockReturnValueOnce(createQuery(members));

    const result = await getEventRoster();

    expect(result).toEqual({
      teams: [{ ...teams[0], name: "Event Team" }],
      people,
      members,
    });

    expect(from).toHaveBeenNthCalledWith(1, "event_teams");
    expect(from).toHaveBeenNthCalledWith(2, "event_personnel");
    expect(from).toHaveBeenNthCalledWith(3, "event_team_members");
  });

  it("returns empty arrays when the roster has no records", async () => {
    from
      .mockReturnValueOnce(createQuery(null))
      .mockReturnValueOnce(createQuery(null))
      .mockReturnValueOnce(createQuery(null));

    const result = await getEventRoster();

    expect(result).toEqual({
      teams: [],
      people: [],
      members: [],
    });
  });

  it("throws an error when retrieving the event roster fails", async () => {
    const error = new Error("Could not retrieve event teams.");

    from
      .mockReturnValueOnce(createQuery([], error))
      .mockReturnValueOnce(createQuery([]))
      .mockReturnValueOnce(createQuery([]));

    await expect(getEventRoster()).rejects.toThrow(
      "Could not retrieve event teams.",
    );
  });

  it("orders event teams and personnel by name", async () => {
    const teamsQuery = createQuery([]);
    const peopleQuery = createQuery([]);
    const membersQuery = createQuery([]);

    from
      .mockReturnValueOnce(teamsQuery)
      .mockReturnValueOnce(peopleQuery)
      .mockReturnValueOnce(membersQuery);

    await getEventRoster();

    expect(teamsQuery.order).toHaveBeenCalledWith("name");
    expect(peopleQuery.order).toHaveBeenCalledWith("display_name");
  });

  // -----------------------------------------
  // SAVE EVENT PERSONNEL
  // -----------------------------------------

  it("adds an additional member through the administrator RPC", async () => {
    rpc.mockResolvedValue({ error: null });
    await saveAdditionalEventTeamMember("team-1", null, "Alex", "videographer");
    expect(rpc).toHaveBeenCalledWith("save_additional_event_team_member", {
      p_team_id: "team-1", p_person_id: null, p_display_name: "Alex", p_role: "videographer",
    });
  });

  it("reports duplicate names when adding a team member", async () => {
    rpc.mockResolvedValue({ error: { code: "23505" } });
    await expect(saveAdditionalEventTeamMember("team-1", null, "Alex", "videographer"))
      .rejects.toThrow("A team member with that name already exists.");
  });

  it("saves event personnel information", async () => {
    const query = createQuery();

    from.mockReturnValue(query);

    await saveEventPosition("person-1", "Alex", true);

    expect(from).toHaveBeenCalledWith("event_personnel");

    expect(query.update).toHaveBeenCalledWith({
      display_name: "Alex",
      is_active: true,
    });

    expect(query.eq).toHaveBeenCalledWith("id", "person-1");
    expect(query.single).toHaveBeenCalled();
  });

  it("trims spaces from an event personnel name", async () => {
    const query = createQuery();

    from.mockReturnValue(query);

    await saveEventPosition("person-1", "  Alex  ", true);

    expect(query.update).toHaveBeenCalledWith({
      display_name: "Alex",
      is_active: true,
    });
  });

  it("saves an empty personnel name as null", async () => {
    const query = createQuery();

    from.mockReturnValue(query);

    await saveEventPosition("person-1", "   ", false);

    expect(query.update).toHaveBeenCalledWith({
      display_name: null,
      is_active: false,
    });
  });

  it("throws an error when saving event personnel fails", async () => {
    const error = new Error("Personnel update failed.");

    from.mockReturnValue(createQuery(null, error));

    await expect(saveEventPosition("person-1", "Alex", true)).rejects.toThrow(
      "Personnel update failed.",
    );
  });

  // -----------------------------------------
  // ACTIVATE OR DEACTIVATE EVENT TEAM
  // -----------------------------------------

  it("activates an event team", async () => {
    const query = createQuery();

    from.mockReturnValue(query);

    await setEventTeamActive("team-1", true);

    expect(from).toHaveBeenCalledWith("event_teams");
    expect(query.update).toHaveBeenCalledWith({
      is_active: true,
    });
    expect(query.eq).toHaveBeenCalledWith("id", "team-1");
    expect(query.single).toHaveBeenCalled();
  });

  it("deactivates an event team", async () => {
    const query = createQuery();

    from.mockReturnValue(query);

    await setEventTeamActive("team-1", false);

    expect(query.update).toHaveBeenCalledWith({
      is_active: false,
    });
  });

  it("throws an error when updating an event team fails", async () => {
    const error = new Error("Team update failed.");

    from.mockReturnValue(createQuery(null, error));

    await expect(setEventTeamActive("team-1", false)).rejects.toThrow(
      "Team update failed.",
    );
  });

  // -----------------------------------------
  // ASSIGN EVENT TEAM
  // -----------------------------------------

  it("assigns an event team to a booking", async () => {
    rpc.mockResolvedValue({ error: null });

    await assignEventTeam("booking-1", "team-1");

    expect(rpc).toHaveBeenCalledWith("assign_booking_event_team", {
      p_booking_id: "booking-1",
      p_team_id: "team-1",
    });
  });

  it("throws an error when event team assignment fails", async () => {
    const error = new Error("Team assignment failed.");

    rpc.mockResolvedValue({ error });

    await expect(assignEventTeam("booking-1", "team-1")).rejects.toThrow(
      "Team assignment failed.",
    );
  });

  // -----------------------------------------
  // GET BOOKING EVENT ASSIGNMENTS
  // -----------------------------------------

  it("returns an empty object when there are no booking IDs", async () => {
    const result = await getBookingEventAssignments([]);

    expect(result).toEqual({});
    expect(from).not.toHaveBeenCalled();
  });

  it("returns null for a large-event booking without an assigned team", async () => {
    const bookingsQuery = createQuery([{ id: "booking-1" }]);

    const teamsQuery = createQuery([]);

    from.mockReturnValueOnce(bookingsQuery).mockReturnValueOnce(teamsQuery);

    const result = await getBookingEventAssignments(["booking-1"]);

    expect(result).toEqual({
      "booking-1": null,
    });

    expect(bookingsQuery.eq).toHaveBeenCalledWith(
      "service_category",
      "large_event",
    );
  });

  it("gets the assigned event team and its members", async () => {
    const bookingsQuery = createQuery([{ id: "booking-1" }]);

    const teamsQuery = createQuery([
      {
        booking_id: "booking-1",
        team_name: "Wedding Team",
        booking_event_member_reservations: [
          {
            display_name: "Alex",
            role: "photographer",
          },
        ],
      },
    ]);

    from.mockReturnValueOnce(bookingsQuery).mockReturnValueOnce(teamsQuery);

    const result = await getBookingEventAssignments(["booking-1"]);

    expect(result["booking-1"]).toEqual({
      name: "Wedding Team",
      members: [`Alex · ${eventRoles.photographer}`],
    });
  });

  it("sorts assigned event members according to their role order", async () => {
    const firstRole = eventPositionRoles[0];
    const secondRole = eventPositionRoles[1];

    const bookingsQuery = createQuery([{ id: "booking-1" }]);

    const teamsQuery = createQuery([
      {
        booking_id: "booking-1",
        team_name: "Event Team",
        booking_event_member_reservations: [
          {
            display_name: "Second Person",
            role: secondRole,
          },
          {
            display_name: "First Person",
            role: firstRole,
          },
        ],
      },
    ]);

    from.mockReturnValueOnce(bookingsQuery).mockReturnValueOnce(teamsQuery);

    const result = await getBookingEventAssignments(["booking-1"]);

    expect(result["booking-1"]?.members).toEqual([
      `First Person · ${eventRoles[firstRole]}`,
      `Second Person · ${eventRoles[secondRole]}`,
    ]);
  });

  it("trims member names and uses the role when the name is empty", async () => {
    const bookingsQuery = createQuery([{ id: "booking-1" }]);

    const teamsQuery = createQuery([
      {
        booking_id: "booking-1",
        team_name: "Event Team",
        booking_event_member_reservations: [
          {
            display_name: "  Alex  ",
            role: "photographer",
          },
          {
            display_name: "   ",
            role: "videographer",
          },
          {
            display_name: null,
            role: "assistant_photographer",
          },
        ],
      },
    ]);

    from.mockReturnValueOnce(bookingsQuery).mockReturnValueOnce(teamsQuery);

    const result = await getBookingEventAssignments(["booking-1"]);

    expect(result["booking-1"]?.members).toContain(
      `Alex · ${eventRoles.photographer}`,
    );

    expect(result["booking-1"]?.members).toContain(eventRoles.videographer);

    expect(result["booking-1"]?.members).toContain(
      eventRoles.assistant_photographer,
    );
  });

  it("returns empty member lists when an assigned team has no members", async () => {
    const bookingsQuery = createQuery([{ id: "booking-1" }]);

    const teamsQuery = createQuery([
      {
        booking_id: "booking-1",
        team_name: "Event Team",
        booking_event_member_reservations: [],
      },
    ]);

    from.mockReturnValueOnce(bookingsQuery).mockReturnValueOnce(teamsQuery);

    const result = await getBookingEventAssignments(["booking-1"]);

    expect(result["booking-1"]).toEqual({
      name: "Event Team",
      members: [],
    });
  });

  it("throws an error when retrieving booking assignments fails", async () => {
    const error = new Error("Could not retrieve assignments.");

    from
      .mockReturnValueOnce(createQuery([], error))
      .mockReturnValueOnce(createQuery([]));

    await expect(getBookingEventAssignments(["booking-1"])).rejects.toThrow(
      "Could not retrieve assignments.",
    );
  });

  it("uses the supplied abort signal for both queries", async () => {
    const controller = new AbortController();

    const bookingsQuery = createQuery([]);
    const teamsQuery = createQuery([]);

    from.mockReturnValueOnce(bookingsQuery).mockReturnValueOnce(teamsQuery);

    await getBookingEventAssignments(["booking-1"], controller.signal);

    expect(bookingsQuery.abortSignal).toHaveBeenCalledWith(controller.signal);

    expect(teamsQuery.abortSignal).toHaveBeenCalledWith(controller.signal);
  });

  it("does not use abortSignal when no signal is supplied", async () => {
    const bookingsQuery = createQuery([]);
    const teamsQuery = createQuery([]);

    from.mockReturnValueOnce(bookingsQuery).mockReturnValueOnce(teamsQuery);

    await getBookingEventAssignments(["booking-1"]);

    expect(bookingsQuery.abortSignal).not.toHaveBeenCalled();
    expect(teamsQuery.abortSignal).not.toHaveBeenCalled();
  });

  // -----------------------------------------
  // BATCH PROCESSING
  // -----------------------------------------

  it("processes booking IDs in batches of 50", async () => {
    const bookingIds = Array.from(
      { length: 51 },
      (_, index) => `booking-${index + 1}`,
    );

    const firstBookings = createQuery([]);
    const firstTeams = createQuery([]);
    const secondBookings = createQuery([]);
    const secondTeams = createQuery([]);

    from
      .mockReturnValueOnce(firstBookings)
      .mockReturnValueOnce(firstTeams)
      .mockReturnValueOnce(secondBookings)
      .mockReturnValueOnce(secondTeams);

    const result = await getBookingEventAssignments(bookingIds);

    expect(result).toEqual({});
    expect(from).toHaveBeenCalledTimes(4);

    expect(firstBookings.in).toHaveBeenCalledWith(
      "id",
      bookingIds.slice(0, 50),
    );

    expect(firstTeams.in).toHaveBeenCalledWith(
      "booking_id",
      bookingIds.slice(0, 50),
    );

    expect(secondBookings.in).toHaveBeenCalledWith("id", bookingIds.slice(50));

    expect(secondTeams.in).toHaveBeenCalledWith(
      "booking_id",
      bookingIds.slice(50),
    );
  });
});
