const EBML_HEADER = 0x1a45dfa3;
const DOC_TYPE = 0x4282;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;

function variableInteger(buffer, offset, end, maxWidth, keepMarker = false) {
  const first = offset < end ? buffer[offset] : 0;
  if (!first) return null;
  let marker = 0x80;
  let width = 1;
  while (!(first & marker)) {
    marker >>= 1;
    width++;
  }
  if (width > maxWidth || offset + width > end) return null;
  let value = keepMarker ? first : first & (marker - 1);
  let unknown = !keepMarker && value === marker - 1;
  for (let i = 1; i < width; i++) {
    const byte = buffer[offset + i];
    unknown &&= byte === 0xff;
    value = value * 256 + byte;
  }
  return { value, width, unknown };
}

function element(buffer, offset, limit) {
  const id = variableInteger(buffer, offset, limit, 4, true);
  if (!id) return null;
  const size = variableInteger(buffer, offset + id.width, limit, 8);
  if (!size) return null;
  const start = offset + id.width + size.width;
  const end = size.unknown ? limit : start + size.value;
  if (end > limit) return null;
  return { id: id.value, start, end, unknown: size.unknown };
}

function hasBlockPayload(buffer, block) {
  const track = variableInteger(buffer, block.start, block.end, 8);
  // The track number, timestamp and flags must be followed by frame bytes.
  return Boolean(track?.value && !track.unknown && block.start + track.width + 3 < block.end);
}

function clusterHasMedia(buffer, cluster) {
  for (let pos = cluster.start; pos < cluster.end;) {
    const child = element(buffer, pos, cluster.end);
    if (!child || child.unknown || child.id === CLUSTER) return false;
    if (child.id === SIMPLE_BLOCK && hasBlockPayload(buffer, child)) return true;
    if (child.id === BLOCK_GROUP) {
      for (let inner = child.start; inner < child.end;) {
        const block = element(buffer, inner, child.end);
        if (!block || block.unknown) return false;
        if (block.id === BLOCK && hasBlockPayload(buffer, block)) return true;
        inner = block.end;
      }
    }
    pos = child.end;
  }
  return false;
}

function validateWebmStructure(buffer) {
  const header = element(buffer, 0, buffer.length);
  if (!header || header.id !== EBML_HEADER || header.unknown) return false;
  let webm = false;
  for (let pos = header.start; pos < header.end;) {
    const child = element(buffer, pos, header.end);
    if (!child || child.unknown) return false;
    if (child.id === DOC_TYPE) webm = buffer.subarray(child.start, child.end).equals(Buffer.from('webm'));
    pos = child.end;
  }
  if (!webm) return false;

  const segment = element(buffer, header.end, buffer.length);
  if (!segment || segment.id !== SEGMENT) return false;
  for (let pos = segment.start; pos < segment.end;) {
    const child = element(buffer, pos, segment.end);
    if (!child) return false;
    if (child.id === CLUSTER && clusterHasMedia(buffer, child)) return true;
    if (child.unknown) return false;
    pos = child.end;
  }
  return false;
}

function validateOggStructure(buffer) {
  let hasPayload = false;
  for (let pos = 0; pos < buffer.length;) {
    if (buffer.length - pos < 27 || buffer.toString('ascii', pos, pos + 4) !== 'OggS' || buffer[pos + 4] !== 0) return false;
    const table = pos + 27;
    const payload = table + buffer[pos + 26];
    if (payload > buffer.length) return false;
    let end = payload;
    for (let i = table; i < payload; i++) end += buffer[i];
    if (end > buffer.length) return false;
    hasPayload ||= end > payload;
    pos = end;
  }
  return hasPayload;
}

module.exports = { validateWebmStructure, validateOggStructure };
