import * as path from 'node:path';
import * as semver from 'semver';
import {CodeAnalyzerImpl} from '../../../src/lib/code-analyzer';
import {resolveFlowAnalyzerScanOptions} from '../../../src/lib/flow-analyzer/config-file';
import {Workspace} from '../../../src/lib/workspace';
import {SpyDisplay, StubFileHandler, StubSettingsManager, StubSpyCliCommandExecutor, StubVscodeWorkspace} from '../../stubs';

const firstRoot = path.resolve('first-project');
const flowRoot = path.resolve('flow-project');
const flow = path.join(flowRoot, 'flows', 'Sample.flow-meta.xml');

function createWorkspace(folders: string[] = [firstRoot, flowRoot], targets: string[] = [flow]): Promise<Workspace> {
    const vscodeWorkspace = new StubVscodeWorkspace();
    vscodeWorkspace.getWorkspaceFoldersReturnValue = folders;
    return Workspace.fromTargetPaths(targets, vscodeWorkspace, new StubFileHandler());
}

describe('Flow Analyzer config path', () => {
    it.each([true, false])('runs from the target workspace when a standard config exists: %s', async configExists => {
        const cli = new StubSpyCliCommandExecutor();
        cli.getSfCliPluginVersionReturnValue = new semver.SemVer('5.16.0');
        const settings = new StubSettingsManager();
        settings.getCodeAnalyzerConfigFileReturnValue = 'code-analyzer.yml';
        settings.getCodeAnalyzerRuleSelectorsReturnValue = 'pmd,flow-analyzer';
        const fileHandler = new StubFileHandler();
        fileHandler.existsReturnValue = configExists;
        fileHandler.createTempFileReturnValue = path.resolve(__dirname, '../../test-data/sample-code-analyzer-run-output.json');
        const analyzer = new CodeAnalyzerImpl(cli, settings, new SpyDisplay(), fileHandler);

        await analyzer.scan(await createWorkspace());

        const {args, options} = cli.execCallHistory[0];
        expect(options?.cwd).toBe(flowRoot);
        if (configExists) {
            expect(args).toEqual(expect.arrayContaining(['-c', path.join(flowRoot, 'code-analyzer.yml')]));
        } else {
            expect(args).not.toContain('-c');
        }
    });

    it.each([
        {setting: 'code-analyzer.yml', selector: 'pmd', expected: 'code-analyzer.yml'},
        {setting: '', selector: 'flow-analyzer', expected: ''},
        {setting: path.join(firstRoot, 'custom.yml'), selector: 'flow-analyzer', expected: path.join(firstRoot, 'custom.yml')},
        {setting: 'custom.yml', selector: 'flow-analyzer', expected: path.join(flowRoot, 'custom.yml')},
        {setting: './code-analyzer.yaml', selector: 'flow-analyzer', expected: ''}
    ])('resolves "$setting" for $selector when the file is absent', async ({setting, selector, expected}) => {
        const fileHandler = new StubFileHandler();
        fileHandler.existsReturnValue = false;
        const options = await resolveFlowAnalyzerScanOptions(setting, selector, await createWorkspace(), fileHandler);
        expect(options.configFile).toBe(expected);
    });

    it('uses the first workspace folder when the targets are outside all open folders', async () => {
        const workspace = await createWorkspace([firstRoot, flowRoot], [path.resolve('standalone.flow-meta.xml')]);
        const options = await resolveFlowAnalyzerScanOptions('code-analyzer.yml', 'flow-analyzer', workspace, new StubFileHandler());
        expect(options).toEqual({configFile: path.join(firstRoot, 'code-analyzer.yml'), cwd: firstRoot});
    });

    it('uses the inherited working directory when no workspace folder is open', async () => {
        const options = await resolveFlowAnalyzerScanOptions(
            'code-analyzer.yml', 'flow-analyzer', await createWorkspace([]), new StubFileHandler());
        expect(options).toEqual({configFile: 'code-analyzer.yml', cwd: undefined});
    });
});
