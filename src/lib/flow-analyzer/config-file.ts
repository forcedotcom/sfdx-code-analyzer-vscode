import * as path from 'node:path';
import type {FileHandler} from '../fs-utils';
import type {Workspace} from '../workspace';

export async function resolveFlowAnalyzerScanOptions(
    configFile: string,
    ruleSelector: string,
    workspace: Workspace,
    fileHandler: FileHandler
): Promise<{configFile: string; cwd?: string}> {
    if (!ruleSelector?.toLowerCase().split(/[^a-z0-9_-]+/).includes('flow-analyzer')) {
        return {configFile};
    }

    const folders = workspace.getWorkspaceFolders();
    const targets = workspace.getRawTargetPaths();
    const cwd = folders.find(folder => targets.some(target => isWithinFolder(folder, target))) ?? folders[0];
    if (!configFile || path.isAbsolute(configFile)) {
        return {configFile, cwd};
    }

    const relativePath = path.normalize(configFile);
    const resolvedPath = cwd ? path.resolve(cwd, configFile) : configFile;
    if ((relativePath === 'code-analyzer.yml' || relativePath === 'code-analyzer.yaml')
        && !await fileHandler.exists(resolvedPath)) {
        return {configFile: '', cwd};
    }
    return {configFile: resolvedPath, cwd};
}

function isWithinFolder(folder: string, target: string): boolean {
    const relative = path.relative(folder, target);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}
