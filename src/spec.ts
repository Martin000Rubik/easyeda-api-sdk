/**
 * 原理图清单格式定义 / Schematic spec types
 *
 * 坐标单位：10 mil（与原理图画布一致，1 inch = 100）。
 * ref 只是清单内的逻辑名，用于 nets 引用；designator 才是落图后的真实位号。
 */

export interface SpecComponent {
	/** 清单内逻辑名，nets 用它引用 */
	ref: string;
	/** 库搜索关键词，如 '0402WGF'、'0603B103' */
	keyword: string;
	/** 落图后指定的位号，省略则由 EDA 自动分配（可能停留在 R?） */
	designator?: string;
	/** 锚点 X（10 mil）。省略则按 grid 自动排布 */
	x?: number;
	/** 锚点 Y（10 mil）。省略则按 grid 自动排布 */
	y?: number;
	/** 旋转角度 0 / 90 / 180 / 270 */
	rotation?: number;
}

export interface SpecNet {
	/** 网络名，会写入导线 */
	name: string;
	/** [ref, 引脚号] 序列，第一个作为走线起点 */
	nodes: Array<[string, string]>;
}

export interface SpecGrid {
	x0: number;
	y0: number;
	dx: number;
	dy: number;
	cols: number;
}

export interface SchematicSpec {
	components: SpecComponent[];
	nets: SpecNet[];
	grid?: SpecGrid;
}

/** 内置示例：分压 + 滤波，用于验证整条链路 */
export const exampleSpec: SchematicSpec = {
	grid: { x0: 260, y0: 200, dx: 200, dy: 150, cols: 4 },
	components: [
		{ ref: 'A', keyword: '0402WGF', designator: 'R1', x: 260, y: 200 },
		{ ref: 'B', keyword: '0402WGF', designator: 'R2', x: 460, y: 320 },
		{ ref: 'C', keyword: '0603B103', designator: 'C1', x: 660, y: 200 },
	],
	nets: [
		{ name: 'NET_A', nodes: [['A', '2'], ['B', '1'], ['C', '1']] },
		{ name: 'NET_B', nodes: [['B', '2'], ['C', '2']] },
	],
};
