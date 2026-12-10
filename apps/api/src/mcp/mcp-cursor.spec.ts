import { decodeCursor, encodeCursor } from './mcp.service';

describe('MCP tools/list cursors', () => {
  it('round-trips project and toolset cursors', () => {
    expect(decodeCursor(encodeCursor({ v: 3, t: 'r', o: 200 }))).toEqual({
      v: 3,
      t: 'r',
      o: 200,
    });
    expect(decodeCursor(encodeCursor({ v: 3, s: 7, t: 'rw', o: 400 }))).toEqual({
      v: 3,
      s: 7,
      t: 'rw',
      o: 400,
    });
  });

  it('rejects malformed cursors', () => {
    const raw = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    expect(decodeCursor('not base64 json')).toBeNull();
    expect(decodeCursor(raw({ v: 1, s: 'x', t: 'r', o: 0 }))).toBeNull();
    expect(decodeCursor(raw({ v: 1, t: 'r', o: -1 }))).toBeNull();
  });
});
