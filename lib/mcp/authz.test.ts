import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  type Capability,
  linkAllows,
  type Role,
  roleAllows,
} from "./authz";

// The full role × capability matrix from SPEC §3.2, hardcoded independently
// of the implementation so a policy edit must be made in both places on
// purpose. All 28 cases (SPEC §6: write those tests, all of them).
const EXPECTED: Record<Role, Record<Capability, boolean>> = {
  owner: {
    read: true,
    comment: true,
    write: true,
    manage: true,
    delete: true,
    transfer: true,
    approve: true,
  },
  editor: {
    read: true,
    comment: true,
    write: true,
    manage: false,
    delete: false,
    transfer: false,
    approve: true,
  },
  commenter: {
    read: true,
    comment: true,
    write: false,
    manage: false,
    delete: false,
    transfer: false,
    approve: true,
  },
  viewer: {
    read: true,
    comment: false,
    write: false,
    manage: false,
    delete: false,
    transfer: false,
    approve: false,
  },
};

describe("roleAllows — full role × capability matrix", () => {
  for (const role of Object.keys(EXPECTED) as Role[]) {
    for (const cap of CAPABILITIES) {
      const expected = EXPECTED[role][cap];
      it(`${role} ${expected ? "can" : "cannot"} ${cap}`, () => {
        expect(roleAllows(role, cap)).toBe(expected);
      });
    }
  }
});

describe("linkAllows — anonymous link access", () => {
  it("public documents are readable via link", () => {
    expect(linkAllows("public", "read")).toBe(true);
  });

  for (const cap of CAPABILITIES.filter((c) => c !== "read")) {
    it(`public documents do NOT allow ${cap} via link`, () => {
      expect(linkAllows("public", cap)).toBe(false);
    });
  }

  for (const cap of CAPABILITIES) {
    it(`private documents do NOT allow ${cap} via link`, () => {
      expect(linkAllows("private", cap)).toBe(false);
    });
  }
});
