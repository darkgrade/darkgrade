/**
 * The geometry the scenes are posed with: points, matrices, colours, boxes, rays and the things that stand in
 * a scene. Matrices are column-major, as the GPU reads them; angles are radians unless a name says degrees.
 */

export function clamp(value: number, least: number, most: number): number {
    return Math.max(least, Math.min(most, value))
}

export function degreesToRadians(degrees: number): number {
    return (degrees * Math.PI) / 180
}

/** The remainder of a division that is never negative. */
export function wrap(value: number, modulus: number): number {
    return ((value % modulus) + modulus) % modulus
}

export class Vector2 {
    constructor(
        public x = 0,
        public y = 0
    ) {}

    set(x: number, y: number): this {
        this.x = x
        this.y = y
        return this
    }
}

export class Vector3 {
    constructor(
        public x = 0,
        public y = 0,
        public z = 0
    ) {}

    set(x: number, y: number, z: number): this {
        this.x = x
        this.y = y
        this.z = z
        return this
    }

    setScalar(value: number): this {
        return this.set(value, value, value)
    }

    setY(y: number): this {
        this.y = y
        return this
    }

    copy(other: Vector3): this {
        return this.set(other.x, other.y, other.z)
    }

    clone(): Vector3 {
        return new Vector3(this.x, this.y, this.z)
    }

    add(other: Vector3): this {
        return this.set(this.x + other.x, this.y + other.y, this.z + other.z)
    }

    sub(other: Vector3): this {
        return this.set(this.x - other.x, this.y - other.y, this.z - other.z)
    }

    addScaledVector(other: Vector3, scale: number): this {
        return this.set(this.x + other.x * scale, this.y + other.y * scale, this.z + other.z * scale)
    }

    multiplyScalar(scale: number): this {
        return this.set(this.x * scale, this.y * scale, this.z * scale)
    }

    divide(other: Vector3): this {
        return this.set(this.x / other.x, this.y / other.y, this.z / other.z)
    }

    negate(): this {
        return this.set(-this.x, -this.y, -this.z)
    }

    dot(other: Vector3): number {
        return this.x * other.x + this.y * other.y + this.z * other.z
    }

    lengthSq(): number {
        return this.dot(this)
    }

    length(): number {
        return Math.sqrt(this.lengthSq())
    }

    normalize(): this {
        return this.multiplyScalar(1 / (this.length() || 1))
    }

    lerp(towards: Vector3, amount: number): this {
        return this.set(
            this.x + (towards.x - this.x) * amount,
            this.y + (towards.y - this.y) * amount,
            this.z + (towards.z - this.z) * amount
        )
    }

    crossVectors(first: Vector3, second: Vector3): this {
        return this.set(
            first.y * second.z - first.z * second.y,
            first.z * second.x - first.x * second.z,
            first.x * second.y - first.y * second.x
        )
    }

    cross(other: Vector3): this {
        return this.crossVectors(this, other)
    }

    getComponent(axis: number): number {
        return axis === 0 ? this.x : axis === 1 ? this.y : this.z
    }

    setComponent(axis: number, value: number): this {
        if (axis === 0) this.x = value
        else if (axis === 1) this.y = value
        else this.z = value
        return this
    }

    fromArray(array: ArrayLike<number>, offset = 0): this {
        return this.set(array[offset], array[offset + 1], array[offset + 2])
    }

    toArray(array: { [index: number]: number }, offset = 0) {
        array[offset] = this.x
        array[offset + 1] = this.y
        array[offset + 2] = this.z
    }

    /** Moves the point by a matrix, dividing by its fourth row: a projection brings it into the view's cube. */
    applyMatrix4(matrix: Matrix4): this {
        const { x, y, z } = this
        const e = matrix.elements
        const scale = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15])
        return this.set(
            (e[0] * x + e[4] * y + e[8] * z + e[12]) * scale,
            (e[1] * x + e[5] * y + e[9] * z + e[13]) * scale,
            (e[2] * x + e[6] * y + e[10] * z + e[14]) * scale
        )
    }

    /** Turns a direction by a matrix, ignoring where the matrix moves things to, and leaves it one long. */
    transformDirection(matrix: Matrix4): this {
        const { x, y, z } = this
        const e = matrix.elements
        return this.set(
            e[0] * x + e[4] * y + e[8] * z,
            e[1] * x + e[5] * y + e[9] * z,
            e[2] * x + e[6] * y + e[10] * z
        ).normalize()
    }

    setFromMatrixColumn(matrix: Matrix4, column: number): this {
        return this.fromArray(matrix.elements, column * 4)
    }

    /** From the world to a viewer's cube: -1..1 across and up. */
    project(viewer: Viewer): this {
        return this.applyMatrix4(viewer.matrixWorldInverse).applyMatrix4(viewer.projectionMatrix)
    }

    unproject(viewer: Viewer): this {
        return this.applyMatrix4(viewer.projectionMatrixInverse).applyMatrix4(viewer.matrixWorld)
    }
}

export class Vector4 {
    constructor(
        public x = 0,
        public y = 0,
        public z = 0,
        public w = 0
    ) {}

    set(x: number, y: number, z: number, w: number): this {
        this.x = x
        this.y = y
        this.z = z
        this.w = w
        return this
    }
}

export class Matrix4 {
    readonly elements = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    /** Which frame it was last given a place among the matrices sent to the GPU, and which place: the painter's own notes. */
    stamp = -1
    slot = -1

    set(
        n11: number,
        n12: number,
        n13: number,
        n14: number,
        n21: number,
        n22: number,
        n23: number,
        n24: number,
        n31: number,
        n32: number,
        n33: number,
        n34: number,
        n41: number,
        n42: number,
        n43: number,
        n44: number
    ): this {
        const e = this.elements
        e[0] = n11
        e[4] = n12
        e[8] = n13
        e[12] = n14
        e[1] = n21
        e[5] = n22
        e[9] = n23
        e[13] = n24
        e[2] = n31
        e[6] = n32
        e[10] = n33
        e[14] = n34
        e[3] = n41
        e[7] = n42
        e[11] = n43
        e[15] = n44
        return this
    }

    identity(): this {
        return this.set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
    }

    copy(other: Matrix4): this {
        this.elements.set(other.elements)
        return this
    }

    makeTranslation(x: number, y: number, z: number): this {
        return this.set(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1)
    }

    makeScale(x: number, y: number, z: number): this {
        return this.set(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1)
    }

    /** A turn about a direction one long through the origin. */
    makeRotationAxis(axis: Vector3, angle: number): this {
        const cosine = Math.cos(angle)
        const sine = Math.sin(angle)
        const rest = 1 - cosine
        const { x, y, z } = axis
        const [restX, restY] = [rest * x, rest * y]
        return this.set(
            restX * x + cosine,
            restX * y - sine * z,
            restX * z + sine * y,
            0,
            restX * y + sine * z,
            restY * y + cosine,
            restY * z - sine * x,
            0,
            restX * z - sine * y,
            restY * z + sine * x,
            rest * z * z + cosine,
            0,
            0,
            0,
            0,
            1
        )
    }

    /** `first` × `second`: what `second` does, then what `first` does. */
    multiplyMatrices(first: Matrix4, second: Matrix4): this {
        const a = first.elements
        const b = second.elements
        const e = this.elements
        const [a11, a12, a13, a14] = [a[0], a[4], a[8], a[12]]
        const [a21, a22, a23, a24] = [a[1], a[5], a[9], a[13]]
        const [a31, a32, a33, a34] = [a[2], a[6], a[10], a[14]]
        const [a41, a42, a43, a44] = [a[3], a[7], a[11], a[15]]
        for (let column = 0; column < 16; column += 4) {
            const [b1, b2, b3, b4] = [b[column], b[column + 1], b[column + 2], b[column + 3]]
            e[column] = a11 * b1 + a12 * b2 + a13 * b3 + a14 * b4
            e[column + 1] = a21 * b1 + a22 * b2 + a23 * b3 + a24 * b4
            e[column + 2] = a31 * b1 + a32 * b2 + a33 * b3 + a34 * b4
            e[column + 3] = a41 * b1 + a42 * b2 + a43 * b3 + a44 * b4
        }
        return this
    }

    /** `first` × `second`, written into an array of matrices at `offset`. */
    static multiplyInto(target: Float32Array, offset: number, first: Matrix4, second: Matrix4) {
        const a = first.elements
        const b = second.elements
        for (let column = 0; column < 16; column += 4) {
            const [b1, b2, b3, b4] = [b[column], b[column + 1], b[column + 2], b[column + 3]]
            target[offset + column] = a[0] * b1 + a[4] * b2 + a[8] * b3 + a[12] * b4
            target[offset + column + 1] = a[1] * b1 + a[5] * b2 + a[9] * b3 + a[13] * b4
            target[offset + column + 2] = a[2] * b1 + a[6] * b2 + a[10] * b3 + a[14] * b4
            target[offset + column + 3] = a[3] * b1 + a[7] * b2 + a[11] * b3 + a[15] * b4
        }
    }

    multiply(other: Matrix4): this {
        return this.multiplyMatrices(this, other)
    }

    premultiply(other: Matrix4): this {
        return this.multiplyMatrices(other, this)
    }

    /** A place, a turn (about x, then y, then z, as the axes turn with it) and a size, as one matrix. */
    compose(position: Vector3, rotation: Vector3, scale: Vector3): this {
        const [cosineX, sineX] = [Math.cos(rotation.x), Math.sin(rotation.x)]
        const [cosineY, sineY] = [Math.cos(rotation.y), Math.sin(rotation.y)]
        const [cosineZ, sineZ] = [Math.cos(rotation.z), Math.sin(rotation.z)]
        return this.set(
            cosineY * cosineZ * scale.x,
            -cosineY * sineZ * scale.y,
            sineY * scale.z,
            position.x,
            (cosineX * sineZ + sineX * sineY * cosineZ) * scale.x,
            (cosineX * cosineZ - sineX * sineY * sineZ) * scale.y,
            -sineX * cosineY * scale.z,
            position.y,
            (sineX * sineZ - cosineX * sineY * cosineZ) * scale.x,
            (sineX * cosineZ + cosineX * sineY * sineZ) * scale.y,
            cosineX * cosineY * scale.z,
            position.z,
            0,
            0,
            0,
            1
        )
    }

    invert(): this {
        const e = this.elements
        const [n11, n21, n31, n41] = [e[0], e[1], e[2], e[3]]
        const [n12, n22, n32, n42] = [e[4], e[5], e[6], e[7]]
        const [n13, n23, n33, n43] = [e[8], e[9], e[10], e[11]]
        const [n14, n24, n34, n44] = [e[12], e[13], e[14], e[15]]
        const t11 =
            n23 * n34 * n42 - n24 * n33 * n42 + n24 * n32 * n43 - n22 * n34 * n43 - n23 * n32 * n44 + n22 * n33 * n44
        const t12 =
            n14 * n33 * n42 - n13 * n34 * n42 - n14 * n32 * n43 + n12 * n34 * n43 + n13 * n32 * n44 - n12 * n33 * n44
        const t13 =
            n13 * n24 * n42 - n14 * n23 * n42 + n14 * n22 * n43 - n12 * n24 * n43 - n13 * n22 * n44 + n12 * n23 * n44
        const t14 =
            n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34
        const determinant = n11 * t11 + n21 * t12 + n31 * t13 + n41 * t14
        if (determinant === 0) return this.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
        const scale = 1 / determinant
        e[0] = t11 * scale
        e[1] =
            (n24 * n33 * n41 -
                n23 * n34 * n41 -
                n24 * n31 * n43 +
                n21 * n34 * n43 +
                n23 * n31 * n44 -
                n21 * n33 * n44) *
            scale
        e[2] =
            (n22 * n34 * n41 -
                n24 * n32 * n41 +
                n24 * n31 * n42 -
                n21 * n34 * n42 -
                n22 * n31 * n44 +
                n21 * n32 * n44) *
            scale
        e[3] =
            (n23 * n32 * n41 -
                n22 * n33 * n41 -
                n23 * n31 * n42 +
                n21 * n33 * n42 +
                n22 * n31 * n43 -
                n21 * n32 * n43) *
            scale
        e[4] = t12 * scale
        e[5] =
            (n13 * n34 * n41 -
                n14 * n33 * n41 +
                n14 * n31 * n43 -
                n11 * n34 * n43 -
                n13 * n31 * n44 +
                n11 * n33 * n44) *
            scale
        e[6] =
            (n14 * n32 * n41 -
                n12 * n34 * n41 -
                n14 * n31 * n42 +
                n11 * n34 * n42 +
                n12 * n31 * n44 -
                n11 * n32 * n44) *
            scale
        e[7] =
            (n12 * n33 * n41 -
                n13 * n32 * n41 +
                n13 * n31 * n42 -
                n11 * n33 * n42 -
                n12 * n31 * n43 +
                n11 * n32 * n43) *
            scale
        e[8] = t13 * scale
        e[9] =
            (n14 * n23 * n41 -
                n13 * n24 * n41 -
                n14 * n21 * n43 +
                n11 * n24 * n43 +
                n13 * n21 * n44 -
                n11 * n23 * n44) *
            scale
        e[10] =
            (n12 * n24 * n41 -
                n14 * n22 * n41 +
                n14 * n21 * n42 -
                n11 * n24 * n42 -
                n12 * n21 * n44 +
                n11 * n22 * n44) *
            scale
        e[11] =
            (n13 * n22 * n41 -
                n12 * n23 * n41 -
                n13 * n21 * n42 +
                n11 * n23 * n42 +
                n12 * n21 * n43 -
                n11 * n22 * n43) *
            scale
        e[12] = t14 * scale
        e[13] =
            (n13 * n24 * n31 -
                n14 * n23 * n31 +
                n14 * n21 * n33 -
                n11 * n24 * n33 -
                n13 * n21 * n34 +
                n11 * n23 * n34) *
            scale
        e[14] =
            (n14 * n22 * n31 -
                n12 * n24 * n31 -
                n14 * n21 * n32 +
                n11 * n24 * n32 +
                n12 * n21 * n34 -
                n11 * n22 * n34) *
            scale
        e[15] =
            (n12 * n23 * n31 -
                n13 * n22 * n31 +
                n13 * n21 * n32 -
                n11 * n23 * n32 -
                n12 * n21 * n33 +
                n11 * n22 * n33) *
            scale
        return this
    }

    /** The longest of the three lengths a matrix stretches the axes to. */
    largestScale(): number {
        const e = this.elements
        return Math.sqrt(
            Math.max(
                e[0] * e[0] + e[1] * e[1] + e[2] * e[2],
                e[4] * e[4] + e[5] * e[5] + e[6] * e[6],
                e[8] * e[8] + e[9] * e[9] + e[10] * e[10]
            )
        )
    }
}

function linearOf(encoded: number): number {
    return encoded < 0.04045 ? encoded * 0.0773993808 : Math.pow(encoded * 0.9478672986 + 0.0521327014, 2.4)
}

/** A linear colour's channel as the screen is given it. */
export function encodedOf(linear: number): number {
    return linear < 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 0.41666) - 0.055
}

/** A colour, kept as linear light so that blends of two are blends of light. Made from the `#rrggbb` a screen shows. */
export class Colour {
    r = 0
    g = 0
    b = 0

    constructor(hex?: string) {
        if (!hex) return
        const value = parseInt(hex.slice(1), 16)
        this.r = linearOf(((value >> 16) & 255) / 255)
        this.g = linearOf(((value >> 8) & 255) / 255)
        this.b = linearOf((value & 255) / 255)
    }

    copy(other: Colour): this {
        this.r = other.r
        this.g = other.g
        this.b = other.b
        return this
    }

    clone(): Colour {
        return new Colour().copy(this)
    }

    lerp(towards: Colour, amount: number): this {
        this.r += (towards.r - this.r) * amount
        this.g += (towards.g - this.g) * amount
        this.b += (towards.b - this.b) * amount
        return this
    }
}

export class Box3 {
    min = new Vector3(Infinity, Infinity, Infinity)
    max = new Vector3(-Infinity, -Infinity, -Infinity)

    expandByPoint(point: Vector3): this {
        this.min.set(Math.min(this.min.x, point.x), Math.min(this.min.y, point.y), Math.min(this.min.z, point.z))
        this.max.set(Math.max(this.max.x, point.x), Math.max(this.max.y, point.y), Math.max(this.max.z, point.z))
        return this
    }

    union(other: Box3): this {
        return this.expandByPoint(other.min).expandByPoint(other.max)
    }

    isEmpty(): boolean {
        return this.max.x < this.min.x || this.max.y < this.min.y || this.max.z < this.min.z
    }

    getCenter(target: Vector3): Vector3 {
        if (this.isEmpty()) return target.set(0, 0, 0)
        return target.copy(this.min).add(this.max).multiplyScalar(0.5)
    }

    getSize(target: Vector3): Vector3 {
        if (this.isEmpty()) return target.set(0, 0, 0)
        return target.copy(this.max).sub(this.min)
    }

    /** Grows to hold another box as a matrix moves it: the box round its eight corners once moved. */
    expandByMovedBox(box: Box3, matrix: Matrix4): this {
        if (box.isEmpty()) return this
        for (let corner = 0; corner < 8; corner++) {
            boxCorner.set(
                corner & 1 ? box.max.x : box.min.x,
                corner & 2 ? box.max.y : box.min.y,
                corner & 4 ? box.max.z : box.min.z
            )
            this.expandByPoint(boxCorner.applyMatrix4(matrix))
        }
        return this
    }

    setFromPositions(positions: ArrayLike<number>): this {
        this.min.set(Infinity, Infinity, Infinity)
        this.max.set(-Infinity, -Infinity, -Infinity)
        for (let offset = 0; offset < positions.length; offset += 3)
            this.expandByPoint(boxCorner.fromArray(positions, offset))
        return this
    }
}

const boxCorner = new Vector3()

/** Every point `normal · point + constant = 0`. */
export class Plane {
    constructor(
        public normal = new Vector3(1, 0, 0),
        public constant = 0
    ) {}

    setFromNormalAndCoplanarPoint(normal: Vector3, point: Vector3): this {
        this.normal.copy(normal)
        this.constant = -point.dot(this.normal)
        return this
    }
}

export class Ray {
    origin = new Vector3()
    direction = new Vector3(0, 0, -1)

    /** From a viewer through a point of its picture: -1..1 across and up. */
    setFromViewer(across: number, up: number, viewer: Viewer): this {
        this.origin.setFromMatrixColumn(viewer.matrixWorld, 3)
        this.direction.set(across, up, 0.5).unproject(viewer).sub(this.origin).normalize()
        return this
    }

    /** Where the ray meets a plane, written to `target`; null when it never does. */
    intersectPlane(plane: Plane, target: Vector3): Vector3 | null {
        const facing = plane.normal.dot(this.direction)
        const height = this.origin.dot(plane.normal) + plane.constant
        if (facing === 0) return height === 0 ? target.copy(this.origin) : null
        const along = -height / facing
        return along >= 0 ? target.copy(this.origin).addScaledVector(this.direction, along) : null
    }
}

let nodesMade = 0

/** Something that stands in a scene: placed, turned and sized against whatever it is added to. */
export class Node {
    /** Counts up as nodes are made: among things the same distance off, the first made is drawn first. */
    readonly id = nodesMade++
    readonly position = new Vector3()
    /** Radians about x, then y, then z. */
    readonly rotation = new Vector3()
    readonly scale = new Vector3(1, 1, 1)
    readonly matrix = new Matrix4()
    /** Where it stands in the world. A node that never moves against its parent shares its parent's. */
    matrixWorld = new Matrix4()
    /** False for a node whose `matrix` is written directly. */
    matrixAutoUpdate = true
    /** True for a node that stands exactly where its parent does: it is never placed, and costs nothing to move. */
    readonly fixed: boolean
    visible = true
    parent: Node | undefined
    readonly children: Node[] = []

    constructor(fixed = false) {
        this.fixed = fixed
    }

    add(...nodes: Node[]): this {
        for (const node of nodes) {
            node.parent?.remove(node)
            node.parent = this
            this.children.push(node)
        }
        return this
    }

    remove(node: Node) {
        const index = this.children.indexOf(node)
        if (index >= 0) this.children.splice(index, 1)
        node.parent = undefined
    }

    /** Works out where this node alone stands in the world, given that its parent has been. */
    place() {
        if (this.fixed && this.parent) {
            this.matrixWorld = this.parent.matrixWorld
            return
        }
        if (this.matrixAutoUpdate) this.matrix.compose(this.position, this.rotation, this.scale)
        if (this.parent) this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix)
        else this.matrixWorld.copy(this.matrix)
    }

    /** Works out where this node and everything under it stand in the world. */
    updateMatrixWorld() {
        this.place()
        for (const child of this.children) child.updateMatrixWorld()
    }

    /** Works out where this node stands in the world, from the top of its scene down to it. */
    updateWorldMatrix() {
        this.parent?.updateWorldMatrix()
        this.place()
    }

    localToWorld(point: Vector3): Vector3 {
        this.updateWorldMatrix()
        return point.applyMatrix4(this.matrixWorld)
    }

    worldToLocal(point: Vector3): Vector3 {
        this.updateWorldMatrix()
        return point.applyMatrix4(inverse.copy(this.matrixWorld).invert())
    }

    getWorldPosition(target: Vector3): Vector3 {
        this.updateWorldMatrix()
        return target.setFromMatrixColumn(this.matrixWorld, 3)
    }

    traverse(visit: (node: Node) => void) {
        visit(this)
        for (const child of this.children) child.traverse(visit)
    }
}

const inverse = new Matrix4()
/** The eye a scene is seen from, through a lens of a given field of view. It looks down its own -z, with +y up. */
export class Viewer {
    readonly position = new Vector3()
    readonly matrixWorld = new Matrix4()
    readonly matrixWorldInverse = new Matrix4()
    /** Into a cube -1..1 on every axis: where points are worked out on the page. */
    readonly projectionMatrix = new Matrix4()
    readonly projectionMatrixInverse = new Matrix4()
    /** Into the GPU's cube, whose depth runs 0..1. */
    readonly projectionForGpu = new Matrix4()
    /** How far the subject is slid right and down in the picture, in shares of the picture's size. */
    private shift = { right: 0, down: 0 }
    private readonly across = new Vector3(1, 0, 0)
    private readonly up = new Vector3(0, 1, 0)
    private readonly back = new Vector3(0, 0, 1)

    constructor(
        public fieldOfViewDegrees = 50,
        public aspect = 1,
        public near = 0.1,
        public far = 2000
    ) {
        this.updateProjectionMatrix()
    }

    /** Turns the viewer, where it stands, to face a point, and works out where it is in the world. */
    lookAt(target: Vector3) {
        const { across, up, back } = this
        back.copy(this.position).sub(target)
        if (back.lengthSq() === 0) back.z = 1
        back.normalize()
        across.set(back.z, 0, -back.x)
        if (across.lengthSq() === 0) {
            // looking straight up or down: lean a hair, as there is no across to find
            back.z += 0.0001
            back.normalize()
            across.set(back.z, 0, -back.x)
        }
        across.normalize()
        up.crossVectors(back, across)
        this.updateMatrixWorld()
    }

    /** Works out where the viewer is in the world from where it stands, facing the way it last looked. */
    updateMatrixWorld() {
        const { across, up, back, position } = this
        this.matrixWorld.set(
            ...[across.x, up.x, back.x, position.x],
            ...[across.y, up.y, back.y, position.y],
            ...[across.z, up.z, back.z, position.z],
            ...[0, 0, 0, 1]
        )
        this.matrixWorldInverse.copy(this.matrixWorld).invert()
    }

    /** Slides the subject `right` of the picture's width to the right and `down` of its height down, without turning the viewer. */
    setShift(right: number, down: number) {
        this.shift.right = right
        this.shift.down = down
    }

    updateProjectionMatrix() {
        const { near, far } = this
        const halfHeight = near * Math.tan(degreesToRadians(this.fieldOfViewDegrees) / 2)
        const height = 2 * halfHeight
        const width = this.aspect * height
        const left = -0.5 * width - this.shift.right * width
        const top = halfHeight + this.shift.down * height
        const [right, bottom] = [left + width, top - height]
        const x = (2 * near) / (right - left)
        const y = (2 * near) / (top - bottom)
        const a = (right + left) / (right - left)
        const b = (top + bottom) / (top - bottom)
        const depth = far - near
        this.projectionMatrix.set(
            x,
            0,
            a,
            0,
            0,
            y,
            b,
            0,
            0,
            0,
            -(far + near) / depth,
            (-2 * far * near) / depth,
            0,
            0,
            -1,
            0
        )
        this.projectionForGpu.set(x, 0, a, 0, 0, y, b, 0, 0, 0, -far / depth, (-far * near) / depth, 0, 0, -1, 0)
        this.projectionMatrixInverse.copy(this.projectionMatrix).invert()
    }
}
