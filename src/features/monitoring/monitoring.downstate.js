import { MonitorDownState } from "./monitoring.downstate.model.js";

/**
 * What is down right now, kept in MongoDB so a restart (deploy, server reboot)
 * doesn't forget an ongoing outage. Entries are `{ id, downSince }`, with
 * `downSince` in ms (or null).
 */
export const downStore = {
  load: async () => {
    const docs = await MonitorDownState.find().lean();
    return docs.map((doc) => ({ id: doc._id, downSince: doc.downSince ? doc.downSince.getTime() : null }));
  },

  /** Replaces the saved set with `entries`. */
  save: async (entries) => {
    await MonitorDownState.bulkWrite([
      ...entries.map(({ id, downSince }) => ({
        replaceOne: {
          filter: { _id: id },
          replacement: { downSince: downSince != null ? new Date(downSince) : null },
          upsert: true,
        },
      })),
      { deleteMany: { filter: { _id: { $nin: entries.map(({ id }) => id) } } } },
    ]);
  },
};
