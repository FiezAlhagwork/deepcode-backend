import { test } from "node:test";
import assert from "node:assert/strict";
import { Contact } from "../../src/features/contact/contact.model.js";
import { deleteContactMessage } from "../../src/features/contact/contact.service.js";

const ID = "64b000000000000000000001";

test("deleteContactMessage removes exactly that message and returns it", async (t) => {
  const remove = t.mock.method(Contact, "findByIdAndDelete", async (id) => ({ _id: id }));
  assert.deepEqual(await deleteContactMessage(ID), { _id: ID });
  assert.deepEqual(remove.mock.calls.map((call) => call.arguments), [[ID]]);
});

test("deleteContactMessage answers 404 when the message doesn't exist", async (t) => {
  t.mock.method(Contact, "findByIdAndDelete", async () => null);
  await assert.rejects(deleteContactMessage(ID), { statusCode: 404, code: "CONTACT_NOT_FOUND" });
});
