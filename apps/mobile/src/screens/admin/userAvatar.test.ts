/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { userAvatarProps } from "./userAvatar";
import { initialsOf } from "../profile/profileName";

test("admin user rows: the avatarUrl from admin-service goes to UserAvatar as is", () => {
  assert.deepEqual(userAvatarProps({ name: "Nguyễn Văn An", email: "an@example.com", avatarUrl: "/api/inventory/avatars/u1/a.jpg" }), { name: "Nguyễn Văn An", avatarUrl: "/api/inventory/avatars/u1/a.jpg" });
});

test("no avatar (missing, null, blank; shipper accounts): null, so UserAvatar shows the initials", () => {
  const shipper = userAvatarProps({ name: "Trần Bình", email: "ship@example.com" });
  assert.equal(shipper.avatarUrl, null);
  assert.equal(initialsOf(shipper.name), "TB");
  assert.equal(userAvatarProps({ name: "An", email: "an@example.com", avatarUrl: null }).avatarUrl, null);
  assert.equal(userAvatarProps({ name: "An", email: "an@example.com", avatarUrl: "  " }).avatarUrl, null);
  // Without a name the initials come from the email, as before.
  assert.equal(initialsOf(userAvatarProps({ name: null, email: "zoe@example.com" }).name), "Z");
});
