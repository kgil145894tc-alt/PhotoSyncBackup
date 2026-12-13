import { describe, expect, it } from "vitest";

import {
  CLIENT_TAB_ITEMS,
  PHOTOGRAPHER_TAB_ITEMS,
  getTabItems,
  getTabRouteIndex,
  isBottomNavVisible,
  isPathInTabSection,
} from "./tab-navigation";

describe("Tab navigation tests", () => {
  describe("getTabItems", () => {
    it("returns client tabs for client routes", () => {
      expect(getTabItems("/home")).toEqual(CLIENT_TAB_ITEMS);
    });

    it("returns photographer tabs for photographer routes", () => {
      expect(getTabItems("/photographer")).toEqual(PHOTOGRAPHER_TAB_ITEMS);
    });

    it("returns photographer tabs for nested photographer routes", () => {
      expect(getTabItems("/photographer/requests/123")).toEqual(
        PHOTOGRAPHER_TAB_ITEMS,
      );
    });
  });

  describe("getTabRouteIndex", () => {
    it("returns the correct client tab index", () => {
      expect(getTabRouteIndex("/home")).toBe(0);
      expect(getTabRouteIndex("/services")).toBe(1);
      expect(getTabRouteIndex("/book")).toBe(2);
      expect(getTabRouteIndex("/about")).toBe(3);
      expect(getTabRouteIndex("/profile")).toBe(4);
    });

    it("returns the correct photographer tab index", () => {
      expect(getTabRouteIndex("/photographer")).toBe(0);
      expect(getTabRouteIndex("/photographer/requests")).toBe(1);
      expect(getTabRouteIndex("/photographer/calendar")).toBe(2);
      expect(getTabRouteIndex("/photographer/services")).toBe(3);
      expect(getTabRouteIndex("/photographer/staff")).toBe(4);
      expect(getTabRouteIndex("/photographer/clients")).toBe(5);
      expect(getTabRouteIndex("/photographer/profile")).toBe(6);
    });

    it("maps calendar slots to the calendar tab", () => {
      expect(getTabRouteIndex("/photographer/calendar-slots")).toBe(2);
    });

    it("maps nested pages to their parent tab", () => {
      expect(getTabRouteIndex("/photographer/requests/booking-123")).toBe(1);
      expect(getTabRouteIndex("/photographer/services/details")).toBe(3);
    });

    it("returns -1 for unknown routes", () => {
      expect(getTabRouteIndex("/unknown")).toBe(-1);
      expect(getTabRouteIndex("/photographer/unknown")).toBe(-1);
    });
  });

  describe("isPathInTabSection", () => {
    it("returns true for exact tab routes", () => {
      expect(isPathInTabSection("/home")).toBe(true);
      expect(isPathInTabSection("/photographer/requests")).toBe(true);
    });

    it("returns true for nested tab routes", () => {
      expect(isPathInTabSection("/photographer/requests/123")).toBe(true);
      expect(isPathInTabSection("/photographer/services/details")).toBe(true);
    });

    it("returns false for unrelated routes", () => {
      expect(isPathInTabSection("/unknown")).toBe(false);
      expect(isPathInTabSection("/photographer/unknown")).toBe(false);
    });
  });

  describe("isBottomNavVisible", () => {
    it("shows bottom navigation on exact client tab routes", () => {
      expect(isBottomNavVisible("/home")).toBe(true);
      expect(isBottomNavVisible("/services")).toBe(true);
      expect(isBottomNavVisible("/book")).toBe(true);
      expect(isBottomNavVisible("/about")).toBe(true);
      expect(isBottomNavVisible("/profile")).toBe(true);
    });

    it("shows bottom navigation on exact photographer tab routes", () => {
      expect(isBottomNavVisible("/photographer")).toBe(true);
      expect(isBottomNavVisible("/photographer/requests")).toBe(true);
      expect(isBottomNavVisible("/photographer/calendar")).toBe(true);
      expect(isBottomNavVisible("/photographer/services")).toBe(true);
      expect(isBottomNavVisible("/photographer/staff")).toBe(true);
      expect(isBottomNavVisible("/photographer/clients")).toBe(true);
      expect(isBottomNavVisible("/photographer/profile")).toBe(true);
    });

    it("shows bottom navigation on calendar slots", () => {
      expect(isBottomNavVisible("/photographer/calendar-slots")).toBe(true);
    });

    it("hides bottom navigation on nested detail pages", () => {
      expect(isBottomNavVisible("/photographer/requests/booking-123")).toBe(
        false,
      );
      expect(isBottomNavVisible("/photographer/messages/123")).toBe(false);
    });

    it("hides bottom navigation on unknown routes", () => {
      expect(isBottomNavVisible("/unknown")).toBe(false);
      expect(isBottomNavVisible("/photographer/unknown")).toBe(false);
    });
  });
});
