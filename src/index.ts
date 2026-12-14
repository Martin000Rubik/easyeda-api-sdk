import type { SchematicSpec } from './spec';
/**
 * 入口文件 / Entry File
 *
 * 最小可用骨架：菜单回调 + 建工程 / 建原理图 / 建 PCB / 放一个器件。
 * 所有在 `headerMenus` 中被引用的方法都必须从这里 `export`。
 *
 * 文档：https://prodocs.lceda.cn/cn/api/guide/
 */
import extensionConfig from '../extension.json' with { type: 'json' };
import { drawSchematic } from './draw';
import { exampleSpec } from './spec';

/** 原理图坐标单位：1 = 0.01 inch = 10 mil */
const SCHEMATIC_UNIT_PER_INCH = 100;

const edaAny = eda as any;

/** 简单延时，用于等待工程树 / 文档异步落地 */
function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function activate(_status?: 'onStartupFinished', _arg?: string): void {}

export function about(): void {
	eda.sys_Dialog.showInformationMessage(
		eda.sys_I18n.text('EasyEDA extension SDK v', undefined, undefined, extensionConfig.version),
		eda.sys_I18n.text('About'),
	);
}

/**
 * 示例流程：新建工程 -> 建原理图 / PCB -> 关联成一块板 -> 打开原理图页 -> 放一个器件
 * 任何一步失败都会以对话框报出，不会静默中断。
 */
export async function createDemoProject(): Promise<void> {
	try {
		eda.sys_Message.showToastMessage('正在创建示例工程…');

		// 1. 新建工程（友好名带时间戳，避免重名）
		const projectUuid = await eda.dmt_Project.createProject(
			`扩展示例工程_${Date.now()}`,
			undefined,
			undefined,
			undefined,
			'由扩展骨架自动创建',
		);
		if (!projectUuid) {
			throw new Error('创建工程失败（返回 undefined）');
		}

		// 2. 打开工程：新建的工程必须先打开，才能操作其中的文档
		if (!(await eda.dmt_Project.openProject(projectUuid))) {
			throw new Error('打开工程失败');
		}
		await eda.dmt_Project.waitForReady(projectUuid);

		// 3. 建原理图与 PCB（新建工程不会自带任何文档）
		const schematicUuid = await eda.dmt_Schematic.createSchematic();
		if (!schematicUuid) {
			throw new Error('创建原理图失败');
		}
		const pcbUuid = await eda.dmt_Pcb.createPcb();
		if (!pcbUuid) {
			throw new Error('创建 PCB 失败');
		}
		await delay(800);
		await eda.dmt_Project.waitForReady(projectUuid);

		// 4. 把原理图与 PCB 关联成同一块 Board
		const boardName = await eda.dmt_Board.createBoard(schematicUuid, pcbUuid);
		await delay(800);
		await eda.dmt_Project.waitForReady(projectUuid);

		// 5. 取默认图页（工程树异步刷新，可能短暂读不到，需轮询重试）
		let pageUuid: string | undefined;
		for (let i = 0; i < 10 && !pageUuid; i++) {
			await delay(500);
			const schematicInfo = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
			pageUuid = schematicInfo?.page?.[0]?.uuid;
			if (!pageUuid) {
				const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
				pageUuid = pages?.find((page: { parentSchematicUuid?: string }) => page.parentSchematicUuid === schematicUuid)?.uuid;
			}
		}
		if (!pageUuid) {
			throw new Error('未找到原理图图页');
		}

		// 画布类 API 要求目标文档处于打开且激活状态
		const tabId = await eda.dmt_EditorControl.openDocument(pageUuid);
		if (!tabId) {
			throw new Error('打开原理图页失败');
		}
		// 3.2.x 没有 waitForDocumentReady，激活后用延时等待画布就绪
		await eda.dmt_EditorControl.activateDocument(tabId);
		await delay(800);

		// 6. 多关键词依次尝试（系统库为模糊搜索，英文通用名未必命中）
		const keywords = ['0402', '0603', '电阻', 'Resistor'];
		const searchLog: string[] = [];
		let device: any;
		for (const keyword of keywords) {
			try {
				const list = await eda.lib_Device.search(keyword, undefined, undefined, undefined, 10, 1);
				searchLog.push(`${keyword}=${list?.length ?? 0}`);
				if (!device && list && list.length > 0) {
					device = list[0];
				}
			}
			catch (error) {
				searchLog.push(`${keyword}=异常(${errorText(error)})`);
			}
		}

		if (!device) {
			eda.sys_Dialog.showInformationMessage(
				`工程已创建（Board: ${boardName ?? '未知'}）。\n库搜索均无结果：${searchLog.join('，')}`,
				'示例工程',
			);
			return;
		}

		// 7. 放置器件（坐标单位 0.01 inch）
		const placed = await eda.sch_PrimitiveComponent.create(
			device,
			2 * SCHEMATIC_UNIT_PER_INCH,
			2 * SCHEMATIC_UNIT_PER_INCH,
			undefined,
			0,
			false,
			true,
			true,
		);
		if (!placed) {
			throw new Error(`放置器件失败（${device.name}）`);
		}

		eda.sys_Dialog.showInformationMessage(
			`示例工程创建完成。\nBoard: ${boardName ?? '未知'}\n图页: ${pageUuid}\n已放置: ${device.name}\n搜索: ${searchLog.join('，')}`,
			'示例工程',
		);
		// 放置后缩放到全部，避免器件在视野外看不到
		await eda.dmt_EditorControl.zoomToAllPrimitives(tabId);
	}
	catch (error) {
		eda.sys_Dialog.showInformationMessage(`创建示例工程失败：${errorText(error)}`, '示例工程');
	}
}

/** 统一执行入口：出图并汇总结果 */
async function runDraw(spec: SchematicSpec, label: string): Promise<void> {
	try {
		eda.sys_Message.showToastMessage('开始批量出图…');
		const result = await drawSchematic(spec);
		const problemLines = result.errors.length
			? `\n问题:\n${result.errors.slice(0, 8).join('\n')}`
			: '\n无问题';
		eda.sys_Dialog.showInformationMessage(
			`${label}\n器件: ${result.placed}\n导线: ${result.wires}${problemLines}`,
			'批量出图',
		);
	}
	catch (error) {
		eda.sys_Dialog.showInformationMessage(`批量出图失败：${errorText(error)}`, '批量出图');
	}
}

/** 当前原理图页上按内置示例清单出图 */
export async function drawFromExample(): Promise<void> {
	await runDraw(exampleSpec, '内置示例清单');
}

/** 从 JSON 文件读取清单出图（路径在输入框填写） */
export async function drawFromJsonFile(): Promise<void> {
	try {
		const path = await new Promise<string>((resolve) => {
			eda.sys_Dialog.showInputDialog(
				'',
				'',
				'清单 JSON 的绝对路径',
				'text',
				undefined,
				undefined,
				(value: any) => resolve(String(value ?? '')),
			);
		});
		if (!path) {
			return;
		}

		const raw = await edaAny.sys_FileSystem.readFileFromFileSystem(path);
		const text = typeof raw === 'string' ? raw : await (raw as any)?.text?.();
		if (!text) {
			throw new Error('读取文件失败或内容为空（请确认路径在工程目录内）');
		}

		const spec = JSON.parse(text) as SchematicSpec;
		await runDraw(spec, path);
	}
	catch (error) {
		eda.sys_Dialog.showInformationMessage(`批量出图失败：${errorText(error)}`, '批量出图');
	}
}
