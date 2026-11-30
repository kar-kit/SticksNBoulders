import {
  claimAccessCodeUse,
  createAccessCode,
  recordAccessCodeClaimant,
  releaseAccessCodeUse,
  setAccessCodeRevoked,
  type CounterWriteDeps,
} from "./write";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const CODE = "EA-4F7K2X9M";
const DB = "sticksnboulders";

/** Records every call the helper makes to the writer, and answers like it. */
function deps() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const record =
    (method: string) =>
    async (params: Record<string, unknown>) => {
      calls.push({ method, params });
      return { $id: String(params.rowId) };
    };
  const value: CounterWriteDeps = {
    writer: {
      createRow: record("createRow") as never,
      updateRow: record("updateRow") as never,
      deleteRow: record("deleteRow") as never,
      incrementRowColumn: record("incrementRowColumn") as never,
      decrementRowColumn: record("decrementRowColumn") as never,
    },
    databaseId: DB,
    newId: () => "unused",
    now: () => NOW,
  };
  return { deps: value, calls };
}

describe("writing an access code", () => {
  it("creates an active, unspent row at the code's own id, stamped for nobody", async () => {
    const { deps: d, calls } = deps();
    await createAccessCode(d, { code: CODE, coachId: "u_coach", label: "Sam", expiresAt: new Date(NOW.getTime() + 86_400_000) });
    expect(calls).toEqual([
      {
        method: "createRow",
        params: {
          databaseId: DB,
          tableId: "access_codes",
          rowId: CODE,
          data: {
            coach_id: "u_coach",
            label: "Sam",
            created_at: NOW.toISOString(),
            expires_at: "2026-12-01T12:00:00.000Z",
            status: "active",
            uses: 0,
          },
          permissions: [],
        },
      },
    ]);
  });

  it("omits the optional columns rather than writing nulls", async () => {
    const { deps: d, calls } = deps();
    await createAccessCode(d, { code: CODE, coachId: null, label: null, expiresAt: new Date(NOW.getTime() + 1) });
    expect(Object.keys(calls[0].params.data as object).sort()).toEqual(["created_at", "expires_at", "status", "uses"]);
  });

  it("refuses a code that would be born expired", async () => {
    const { deps: d, calls } = deps();
    await expect(createAccessCode(d, { code: CODE, coachId: null, label: null, expiresAt: NOW })).rejects.toThrow(/future/);
    await expect(createAccessCode(d, { code: CODE, coachId: null, label: null, expiresAt: new Date(0) })).rejects.toThrow(/future/);
    expect(calls).toEqual([]);
  });

  it("revokes by writing the status and nothing else", async () => {
    const { deps: d, calls } = deps();
    await setAccessCodeRevoked(d, CODE);
    expect(calls).toEqual([
      { method: "updateRow", params: { databaseId: DB, tableId: "access_codes", rowId: CODE, data: { status: "revoked" }, permissions: [] } },
    ]);
  });

  it("claims with one increment of `uses` by 1, bounded at 1", async () => {
    const { deps: d, calls } = deps();
    await claimAccessCodeUse(d, CODE);
    expect(calls).toEqual([
      { method: "incrementRowColumn", params: { databaseId: DB, tableId: "access_codes", rowId: CODE, column: "uses", value: 1, max: 1 } },
    ]);
  });

  it("releases with one decrement of `uses` by 1, bounded at 0", async () => {
    const { deps: d, calls } = deps();
    await releaseAccessCodeUse(d, CODE);
    expect(calls).toEqual([
      { method: "decrementRowColumn", params: { databaseId: DB, tableId: "access_codes", rowId: CODE, column: "uses", value: 1, min: 0 } },
    ]);
  });

  it("records the claimant and the time, and refuses nobody", async () => {
    const { deps: d, calls } = deps();
    await recordAccessCodeClaimant(d, { code: CODE, userId: "u_sam" });
    expect(calls[0].params).toMatchObject({
      tableId: "access_codes",
      rowId: CODE,
      data: { claimed_by: "u_sam", claimed_at: NOW.toISOString() },
      permissions: [],
    });
    await expect(recordAccessCodeClaimant(d, { code: CODE, userId: "" })).rejects.toThrow(/userId/);
  });

  it("never touches the claim columns from a plain write", async () => {
    // The only writer of `uses` is the atomic counter. A create writes 0, and
    // neither the revoke nor the claimant record mentions it.
    const { deps: d, calls } = deps();
    await setAccessCodeRevoked(d, CODE);
    await recordAccessCodeClaimant(d, { code: CODE, userId: "u_sam" });
    for (const call of calls) expect(Object.keys(call.params.data as object)).not.toContain("uses");
  });
});
