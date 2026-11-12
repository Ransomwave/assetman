import { type Document, NodeIO, Primitive } from "@gltf-transform/core";
import {
  cross,
  encodeForRoblox,
  type MeshData,
  type MeshOptions,
  normalize,
  TURN_TO_ROBLOX_FRONT,
} from "./mesh.ts";

/**
 * Converts a .glb/.gltf file into Roblox's binary `.mesh` format (v2.00).
 * Each vertex: position, normal, UV (floats), tangent (4 signed bytes), color (4 bytes).
 */
export async function gltfToMesh(
  sourcePath: string,
  options: MeshOptions,
): Promise<Buffer> {
  const document = await new NodeIO().read(sourcePath);
  const axisScale = TURN_TO_ROBLOX_FRONT.map((sign) => sign * options.scale);
  return encodeForRoblox(collectTriangles(document), options.center, axisScale);
}

/**
 * Merges every triangle primitive in the default scene into one mesh, with node transforms applied.
 */
// ponytail: normals use the node's 3x3 matrix, so non-uniform scales skew them; use the inverse transpose if that shows up.
export function collectTriangles(document: Document): MeshData {
  const root = document.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const mesh: MeshData = { positions: [], normals: [], uvs: [], indices: [] };
  if (!scene) return mesh;

  scene.traverse((node) => {
    const nodeMesh = node.getMesh();
    if (!nodeMesh) return;
    const matrix = node.getWorldMatrix();

    for (const primitive of nodeMesh.listPrimitives()) {
      if (primitive.getMode() !== Primitive.Mode.TRIANGLES) continue;
      appendPrimitive(mesh, primitive, matrix);
    }
  });

  return mesh;
}

function appendPrimitive(
  mesh: MeshData,
  primitive: Primitive,
  matrix: ArrayLike<number>,
): void {
  const position = primitive.getAttribute("POSITION");
  if (!position) return;
  const normal = primitive.getAttribute("NORMAL");
  const uv = primitive.getAttribute("TEXCOORD_0");
  const indices = primitive.getIndices();

  const firstVertex = mesh.positions.length / 3;
  const vertexCount = position.getCount();
  const element: number[] = [];

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const [x, y, z] = position.getElement(vertex, element);
    mesh.positions.push(...transformPoint(matrix, x, y, z));

    if (normal) {
      const [nx, ny, nz] = normal.getElement(vertex, element);
      mesh.normals.push(...normalize(transformDirection(matrix, nx, ny, nz)));
    }

    const [u, v] = uv ? uv.getElement(vertex, element) : [0, 0];
    mesh.uvs.push(u, v);
  }

  const primitiveIndices: number[] = [];
  const indexCount = indices ? indices.getCount() : vertexCount;
  for (let i = 0; i < indexCount; i++) {
    primitiveIndices.push(indices ? indices.getScalar(i) : i);
  }

  const isMirrored = determinant3x3(matrix) < 0;
  for (let i = 0; i + 2 < primitiveIndices.length; i += 3) {
    const [a, b, c] = primitiveIndices.slice(i, i + 3);
    const face = isMirrored ? [a, c, b] : [a, b, c];
    mesh.indices.push(...face.map((index) => index + firstVertex));
  }

  if (!normal) {
    const smoothNormals = computeNormals(mesh, firstVertex, vertexCount);
    mesh.normals.push(...smoothNormals);
  }
}

/** Area-weighted vertex normals for the vertices starting at `firstVertex`. */
function computeNormals(
  mesh: MeshData,
  firstVertex: number,
  vertexCount: number,
): number[] {
  const sums = new Array<number>(vertexCount * 3).fill(0);
  const point = (index: number) =>
    mesh.positions.slice(index * 3, index * 3 + 3);

  for (let i = 0; i < mesh.indices.length; i += 3) {
    const face = mesh.indices.slice(i, i + 3);
    if (face.some((index) => index < firstVertex)) continue;

    const [a, b, c] = face.map(point);
    const edge1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const edge2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const faceNormal = cross(edge1, edge2);

    for (const index of face) {
      const offset = (index - firstVertex) * 3;
      for (let axis = 0; axis < 3; axis++)
        sums[offset + axis] += faceNormal[axis];
    }
  }

  const normals: number[] = [];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    normals.push(...normalize(sums.slice(vertex * 3, vertex * 3 + 3)));
  }
  return normals;
}

function transformPoint(m: ArrayLike<number>, x: number, y: number, z: number) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformDirection(
  m: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
) {
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
}

function determinant3x3(m: ArrayLike<number>): number {
  return (
    m[0] * (m[5] * m[10] - m[9] * m[6]) -
    m[4] * (m[1] * m[10] - m[9] * m[2]) +
    m[8] * (m[1] * m[6] - m[5] * m[2])
  );
}
