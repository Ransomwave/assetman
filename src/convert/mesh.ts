const VERSION_LINE = "version 2.00\n";
const HEADER_SIZE = 12;
const VERTEX_SIZE = 40;
const FACE_SIZE = 12;
const OPAQUE_WHITE = 255;
const SIGNED_BYTE_MAX = 127;
/** Source files face +Z (glTF, and FBX as three.js loads it), Roblox's front is -Z: a 180° turn around Y, like Roblox's importer. */
export const TURN_TO_ROBLOX_FRONT = [-1, 1, -1];

export type MeshOptions = {
  /** Studs per glTF unit (meter). The Roblox Blender plugin's default export scale is 6.4. */
  scale: number;
  /**
   * Centers each mesh on its bounding box, like Roblox's importer. Local `.mesh` files
   * render around their origin, so turning this off keeps the offset from the source file.
   */
  center: boolean;
};

export const DEFAULT_MESH_OPTIONS: MeshOptions = { scale: 1, center: true };

/** Triangles in Roblox space: one entry per vertex, three indices per face. */
export type MeshData = {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
};

/**
 * Optionally centers the mesh on its bounding box, multiplies each axis by `axisScale`
 * (negative values turn the mesh), then encodes it.
 */
export function encodeForRoblox(
  mesh: MeshData,
  center: boolean,
  axisScale: number[],
): Buffer {
  const offset = center ? boundingBoxCenter(mesh.positions) : [0, 0, 0];
  mesh.positions = mesh.positions.map(
    (value, index) => (value - offset[index % 3]) * axisScale[index % 3],
  );
  mesh.normals = mesh.normals.map(
    (value, index) => value * Math.sign(axisScale[index % 3]),
  );
  return encodeMesh(mesh);
}

export function boundingBoxCenter(positions: number[]): number[] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index++) {
    const axis = index % 3;
    min[axis] = Math.min(min[axis], positions[index]);
    max[axis] = Math.max(max[axis], positions[index]);
  }
  return positions.length === 0
    ? [0, 0, 0]
    : min.map((value, axis) => (value + max[axis]) / 2);
}

/**
 * Per-vertex tangents from UV directions (xyz plus the bitangent sign in w), for normal maps.
 */
// ponytail: plain averaged tangents, not MikkTSpace; switch if normal maps show seams.
export function computeTangents(mesh: MeshData): number[] {
  const vertexCount = mesh.positions.length / 3;
  const tangentSums = new Array<number>(vertexCount * 3).fill(0);
  const bitangentSums = new Array<number>(vertexCount * 3).fill(0);
  const point = (index: number) =>
    mesh.positions.slice(index * 3, index * 3 + 3);
  const uv = (index: number) => mesh.uvs.slice(index * 2, index * 2 + 2);

  for (let i = 0; i < mesh.indices.length; i += 3) {
    const face = mesh.indices.slice(i, i + 3);
    const [p0, p1, p2] = face.map(point);
    const [uv0, uv1, uv2] = face.map(uv);

    const edge1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const edge2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const [du1, dv1] = [uv1[0] - uv0[0], uv1[1] - uv0[1]];
    const [du2, dv2] = [uv2[0] - uv0[0], uv2[1] - uv0[1]];
    const uvArea = du1 * dv2 - du2 * dv1;
    if (uvArea === 0) continue;

    const tangent = edge1.map(
      (value, axis) => (value * dv2 - edge2[axis] * dv1) / uvArea,
    );
    const bitangent = edge2.map(
      (value, axis) => (value * du1 - edge1[axis] * du2) / uvArea,
    );
    for (const index of face) {
      for (let axis = 0; axis < 3; axis++) {
        tangentSums[index * 3 + axis] += tangent[axis];
        bitangentSums[index * 3 + axis] += bitangent[axis];
      }
    }
  }

  const tangents: number[] = [];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const normal = mesh.normals.slice(vertex * 3, vertex * 3 + 3);
    const sum = tangentSums.slice(vertex * 3, vertex * 3 + 3);
    const alongNormal = dot(normal, sum);
    const tangent = normalize(
      sum.map((value, axis) => value - normal[axis] * alongNormal),
    );
    const bitangent = bitangentSums.slice(vertex * 3, vertex * 3 + 3);
    const handedness = dot(cross(normal, tangent), bitangent) < 0 ? -1 : 1;
    tangents.push(...tangent, handedness);
  }
  return tangents;
}

export function encodeMesh(mesh: MeshData): Buffer {
  const vertexCount = mesh.positions.length / 3;
  const faceCount = mesh.indices.length / 3;
  const buffer = Buffer.alloc(
    VERSION_LINE.length +
      HEADER_SIZE +
      vertexCount * VERTEX_SIZE +
      faceCount * FACE_SIZE,
  );

  let offset = buffer.write(VERSION_LINE, "ascii");
  offset = buffer.writeUInt16LE(HEADER_SIZE, offset);
  offset = buffer.writeUInt8(VERTEX_SIZE, offset);
  offset = buffer.writeUInt8(FACE_SIZE, offset);
  offset = buffer.writeUInt32LE(vertexCount, offset);
  offset = buffer.writeUInt32LE(faceCount, offset);

  const tangents = computeTangents(mesh);

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const floats = [
      ...mesh.positions.slice(vertex * 3, vertex * 3 + 3),
      ...mesh.normals.slice(vertex * 3, vertex * 3 + 3),
      ...mesh.uvs.slice(vertex * 2, vertex * 2 + 2),
    ];
    for (const value of floats) offset = buffer.writeFloatLE(value, offset);
    for (const component of tangents.slice(vertex * 4, vertex * 4 + 4)) {
      offset = buffer.writeInt8(
        Math.round(component * SIGNED_BYTE_MAX),
        offset,
      );
    }
    for (let channel = 0; channel < 4; channel++) {
      offset = buffer.writeUInt8(OPAQUE_WHITE, offset);
    }
  }

  for (const index of mesh.indices)
    offset = buffer.writeUInt32LE(index, offset);
  return buffer;
}

export function cross(a: number[], b: number[]): number[] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function normalize(vector: number[]): number[] {
  const length = Math.hypot(...vector);
  return length === 0 ? [0, 1, 0] : vector.map((value) => value / length);
}
