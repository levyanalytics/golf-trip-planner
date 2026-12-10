import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  char,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const stayType = pgEnum("stay_type", ["hotel", "rental"]);
export const stayChoice = pgEnum("stay_choice", ["group", "other"]);
export const golfSlot = pgEnum("golf_slot", ["am", "pm", "cant"]);
export const emailKind = pgEnum("email_kind", ["invite", "response", "opt_out", "itinerary", "decline", "rejoin", "spot_removed"]);
export const emailStatus = pgEnum("email_status", ["queued", "sent", "failed"]);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const trips = pgTable("trips", {
  id: uuid("id").primaryKey().defaultRandom(),
  friendToken: text("friend_token").notNull().unique(),
  organizerToken: text("organizer_token").notNull().unique(),
  organizerName: text("organizer_name").notNull(),
  organizerEmail: text("organizer_email").notNull(),
  destinationId: text("destination_id").notNull(),
  destinationName: text("destination_name").notNull(),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  groupSize: smallint("group_size").notNull(),
  budgetPerPersonCents: integer("budget_per_person_cents"),
  organizerHomeAirport: char("organizer_home_airport", { length: 3 }).notNull(),
  arrivalAirport: char("arrival_airport", { length: 3 }).notNull(),
  groupArriveLocal: time("group_arrive_local").notNull(),
  groupDepartLocal: time("group_depart_local").notNull(),
  organizerFlight: jsonb("organizer_flight").notNull(),
  stayType: stayType("stay_type").notNull(),
  stayName: text("stay_name").notNull(),
  stayUrl: text("stay_url"),
  stayAddress: text("stay_address"),
  stayLat: doublePrecision("stay_lat"),
  stayLon: doublePrecision("stay_lon"),
  stayBedrooms: smallint("stay_bedrooms"),
  stayPhotoUrl: text("stay_photo_url"),
  stayTotalCostCents: integer("stay_total_cost_cents"),
  stayNightlyRateCents: integer("stay_nightly_rate_cents"),
  itinerarySentAt: timestamptz("itinerary_sent_at"),
  autoItineraryOn: date("auto_itinerary_on").generatedAlwaysAs(sql`"start_date" - 7`),
  deleteAfter: date("delete_after").generatedAlwaysAs(sql`"end_date" + 30`),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  check("trips_group_size_check", sql`${table.groupSize} BETWEEN 2 AND 16`),
  check("trips_budget_per_person_cents_check", sql`${table.budgetPerPersonCents} >= 0`),
  check("trips_stay_total_cost_cents_check", sql`${table.stayTotalCostCents} >= 0`),
  check("trips_stay_nightly_rate_cents_check", sql`${table.stayNightlyRateCents} >= 0`),
  check("trips_date_order_check", sql`${table.endDate} >= ${table.startDate}`),
  index("trips_delete_after_idx").on(table.deleteAfter),
  index("trips_auto_itinerary_idx").on(table.autoItineraryOn).where(sql`${table.itinerarySentAt} IS NULL`),
]);

export const invitees = pgTable("invitees", {
  id: uuid("id").primaryKey().defaultRandom(),
  tripId: uuid("trip_id").notNull().references(() => trips.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  displayName: text("display_name"),
  invitedAt: timestamptz("invited_at").notNull().defaultNow(),
  respondedAt: timestamptz("responded_at"),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  // Personal link token (for "can't make it" links).
  token: text("token").notNull().unique(),
  declinedAt: timestamptz("declined_at"),
  declineNote: text("decline_note"),
  removedAt: timestamptz("removed_at"),
  replacedAt: timestamptz("replaced_at"),
  replacesInviteeId: uuid("replaces_invitee_id").references((): AnyPgColumn => invitees.id, { onDelete: "set null" }),
  addedLater: boolean("added_later").notNull().default(false),
}, (table) => [
  unique().on(table.tripId, table.email),
  index("invitees_trip_idx").on(table.tripId),
  check("invitees_decline_note_length_check", sql`char_length(${table.declineNote}) <= 1000`),
]);

export const responses = pgTable("responses", {
  inviteeId: uuid("invitee_id").primaryKey().references(() => invitees.id, { onDelete: "cascade" }),
  homeAirport: char("home_airport", { length: 3 }),
  travelers: smallint("travelers").notNull().default(1),
  arrivalAirport: char("arrival_airport", { length: 3 }),
  flight: jsonb("flight"),
  stay: stayChoice("stay").notNull(),
  otherStayName: text("other_stay_name"),
  otherStayUrl: text("other_stay_url"),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
}, (table) => [
  check("responses_travelers_check", sql`${table.travelers} BETWEEN 1 AND 9`),
  check("responses_other_stay_check", sql`${table.stay} = 'group' OR ${table.otherStayName} IS NOT NULL`),
]);

export const courseInterests = pgTable("course_interests", {
  inviteeId: uuid("invitee_id").notNull().references(() => invitees.id, { onDelete: "cascade" }),
  courseId: text("course_id").notNull(),
  courseName: text("course_name").notNull(),
}, (table) => [
  primaryKey({ columns: [table.inviteeId, table.courseId] }),
]);

export const availability = pgTable("availability", {
  inviteeId: uuid("invitee_id").notNull().references(() => invitees.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  slot: golfSlot("slot").notNull(),
}, (table) => [
  primaryKey({ columns: [table.inviteeId, table.day, table.slot] }),
]);

export const emailLog = pgTable("email_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  tripId: uuid("trip_id").notNull().references(() => trips.id, { onDelete: "cascade" }),
  kind: emailKind("kind").notNull(),
  toAddresses: text("to_addresses").array().notNull(),
  subject: text("subject").notNull(),
  status: emailStatus("status").notNull().default("queued"),
  providerId: text("provider_id"),
  error: text("error"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  sentAt: timestamptz("sent_at"),
}, (table) => [
  index("email_log_trip_idx").on(table.tripId, table.createdAt.desc()),
]);
