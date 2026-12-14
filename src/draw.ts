/**
 * 批量出图核心算法 / Batch schematic drawing
 *
 * 只依赖 3.2.x 上确证存在的文档层 API：
 *   lib_Device.search / sch_PrimitiveComponent.create / getAllPins / sch_PrimitiveWire.create
 * 注意：本机 3.2.181 没有 sch_Source* 系列，也没有 lib_Symbol.getGeometry，
 * 因此引脚坐标一律从落图后的 pin 图元读取（getState_X/Y 为绝对坐标，单位 10 mil）。
 */
import type { SchematicSpec } from './spec';

/** 引脚连接点几何（绝对坐标，10 mil） */
export interface PinGeom {
	x: number;
	y: number;
	/** 0 朝右 / 90 朝上 / 180 朝左 / 270 朝下 */
	r: number;
}

export interface PlacedComponent {
	ref: string;
	designator?: string;
	pins: Map<string, PinGeom>;
}

export interface DrawResult {
	placed: number;
	wires: number;
	errors: string[];
}

/** 引出线长度：40 单位 = 400 mil */
const STUB = 40;

const edaAny = eda as any;

/** 按关键词找库器件：优先名字以关键词开头的精确命中 */
async function resolveDevice(keyword: string, cache: Map<string, any>): Promise<any> {
	const cached = cache.get(keyword);
	if (cached)
		return cached;

	const list = await eda.lib_Device.search(keyword, undefined, undefined, undefined, 10, 1);
	const hit = (list ?? []).find(item => item.name && item.name.startsWith(keyword)) ?? (list ?? [])[0];
	if (!hit)
		throw new Error(`库中找不到器件：${keyword}`);
	cache.set(keyword, hit);
	return hit;
}

/** 放置全部器件并收集引脚几何 */
export async function placeComponents(spec: SchematicSpec): Promise<Map<string, PlacedComponent>> {
	const placed = new Map<string, PlacedComponent>();
	const cache = new Map<string, any>();
	const grid = spec.grid ?? { x0: 260, y0: 200, dx: 200, dy: 150, cols: 4 };
	let index = 0;

	for (const item of spec.components) {
		const device = await resolveDevice(item.keyword, cache);
		const x = item.x ?? grid.x0 + (index % grid.cols) * grid.dx;
		const y = item.y ?? grid.y0 + Math.floor(index / grid.cols) * grid.dy;
		index += 1;

		const comp = await eda.sch_PrimitiveComponent.create(
			device,
			x,
			y,
			undefined,
			item.rotation ?? 0,
			false,
			true,
			true,
		);
		if (!comp)
			throw new Error(`放置失败：${item.ref}`);

		// 位号需要走异步状态机才能写回画布
		if (item.designator) {
			try {
				const asyncComp = comp.toAsync();
				asyncComp.setState_Designator(item.designator);
				await asyncComp.done();
			}
			catch {
				// 位号写失败不影响几何，交由用户手动标注
			}
		}

		const pins = await comp.getAllPins();
		const pinMap = new Map<string, PinGeom>();
		for (const pin of pins ?? []) {
			pinMap.set(pin.getState_PinNumber(), {
				x: pin.getState_X(),
				y: pin.getState_Y(),
				r: pin.getState_Rotation(),
			});
		}
		placed.set(item.ref, { ref: item.ref, designator: comp.getState_Designator?.(), pins: pinMap });
	}

	return placed;
}

/** 一条正交折线：源引脚 -> 引出 -> 竖直 -> 目标引脚 */
function buildPolyline(src: PinGeom, dst: PinGeom, k: number): number[] {
	const dir = src.r === 180 ? -1 : 1;
	const baseX = src.x + dir * STUB * k;
	// 同高度时省掉零长竖直段，避免非法折线
	if (Math.abs(src.y - dst.y) < 0.001)
		return [src.x, src.y, baseX, src.y, dst.x, src.y];
	return [src.x, src.y, baseX, src.y, baseX, dst.y, dst.x, dst.y];
}

/** 按网络星形走线（全部从首引脚引出，保证端点重合即连通） */
export async function routeNets(
	spec: SchematicSpec,
	placed: Map<string, PlacedComponent>,
): Promise<{ wires: number; errors: string[] }> {
	let wires = 0;
	const errors: string[] = [];

	for (const net of spec.nets) {
		const head = net.nodes[0];
		if (!head) {
			errors.push(`${net.name}: 节点为空`);
			continue;
		}
		const src = placed.get(head[0])?.pins.get(head[1]);
		if (!src) {
			errors.push(`${net.name}: 找不到引脚 ${head[0]}.${head[1]}`);
			continue;
		}

		let k = 0;
		for (const node of net.nodes.slice(1)) {
			const dst = placed.get(node[0])?.pins.get(node[1]);
			if (!dst) {
				errors.push(`${net.name}: 找不到引脚 ${node[0]}.${node[1]}`);
				continue;
			}
			k += 1;
			try {
				const wire = await eda.sch_PrimitiveWire.create([buildPolyline(src, dst, k)], net.name);
				if (wire)
					wires += 1;
				else
					errors.push(`${net.name}: 导线创建返回空`);
			}
			catch (error) {
				errors.push(`${net.name}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}

	return { wires, errors };
}

/**
 * 完整流程：校验画布 -> 放置 -> 走线 -> 缩放
 * 要求当前激活的是原理图页。
 */
export async function drawSchematic(spec: SchematicSpec): Promise<DrawResult> {
	if (!spec.components?.length)
		throw new Error('清单里没有器件');

	const placed = await placeComponents(spec);
	const { wires, errors } = await routeNets(spec, placed);

	try {
		await edaAny.dmt_EditorControl?.zoomToAllPrimitives?.();
	}
	catch {
		// 缩放失败不影响结果
	}

	return { placed: placed.size, wires, errors };
}
