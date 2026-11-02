<script lang="ts">
    import Icon from "$lib/icons/Icon.svelte";
    import type { IconName } from "$lib/icons/Icon.svelte";

    export let node: any;
    export let expandedFolders: Set<string>;
    export let selectedFile: any;
    export let multiSelectedFiles: Set<string>;
    export let toggleFolder: (path: string) => void;
    export let selectFile: (
        file: any,
        event?: MouseEvent | KeyboardEvent,
    ) => void;
    export let getFileIcon: (type: string) => IconName;
    export let getFileDescription: (node: any) => string;
    export let onFolderAdd:
        ((node: any, event?: MouseEvent) => void) | undefined = undefined;
    export let onFolderDrop:
        ((node: any, files: FileList) => void) | undefined = undefined;
    export let onFileMenu:
        ((node: any, event: MouseEvent) => void) | undefined = undefined;

    $: isExpanded = expandedFolders.has(node.path);
    $: isSelected =
        selectedFile?.path === node.path || multiSelectedFiles.has(node.path);
</script>

{#if node.file_type === "folder"}
    <div
        class="tree-node folder-node"
        class:subpath={node.path.includes("/")}
        data-context-type="folder"
        data-path={node.path}
        data-folder-type={node.name}
    >
        <div
            class="node-label"
            on:click={() => toggleFolder(node.path)}
            on:keydown={(e) => e.key === "Enter" && toggleFolder(node.path)}
            on:dragover|preventDefault
            on:drop|preventDefault={(e) =>
                e.dataTransfer?.files?.length &&
                onFolderDrop?.(node, e.dataTransfer.files)}
            role="button"
            tabindex="0"
        >
            <span class="expand-icon">
                <Icon
                    name={isExpanded ? "chevron-down" : "chevron-right"}
                    size={12}
                />
            </span>
            <span class="icon"
                ><Icon name={getFileIcon(node.file_type)} size={16} /></span
            >
            <!-- 目录名可能很长，也可能就是混淆名恢复后的完整路径；
                 悬停给完整路径，和顶部标签栏「短标签 + 悬停看全」一致 -->
            <span class="name" title={node.path}>{node.name}</span>
            {#if onFolderAdd}
                <button
                    type="button"
                    class="node-action folder-add"
                    title="添加文件"
                    on:click|stopPropagation={(e) => onFolderAdd?.(node, e)}
                >
                    <Icon name="plus" size={13} strokeWidth={2} />
                </button>
            {/if}
        </div>
        {#if node.children && isExpanded}
            <div class="children">
                {#each node.children as child (child.path)}
                    <svelte:self
                        node={child}
                        {expandedFolders}
                        {selectedFile}
                        {multiSelectedFiles}
                        {toggleFolder}
                        {selectFile}
                        {getFileIcon}
                        {getFileDescription}
                        {onFolderAdd}
                        {onFolderDrop}
                        {onFileMenu}
                    />
                {/each}
            </div>
        {/if}
    </div>
{:else}
    <div
        class="tree-node file-node"
        data-path={node.path}
        data-context-type="file"
        class:selected={isSelected}
        on:click={(e) => selectFile(node, e)}
        on:keydown={(e) => e.key === "Enter" && selectFile(node, e)}
        role="button"
        tabindex="0"
    >
        <span class="icon"
            ><Icon name={getFileIcon(node.file_type)} size={16} /></span
        >
        <!-- 两行都是省略号截断的：名字给完整路径，描述给完整说明 -->
        <div class="file-info">
            <span class="name" title={node.path}>{node.name}</span>
            <span class="description" title={getFileDescription(node)}
                >{getFileDescription(node)}</span
            >
        </div>
        {#if onFileMenu}
            <button
                type="button"
                class="node-action file-menu"
                title="更多操作"
                on:click|stopPropagation={(e) => onFileMenu?.(node, e)}
            >
                <Icon name="list" size={13} />
            </button>
        {/if}
    </div>
{/if}

<style>
    .tree-node {
        margin: 2px 0;
        min-width: 0;
    }

    .folder-node {
        margin-bottom: 4px;
    }

    .node-label {
        display: flex;
        align-items: center;
        min-width: 0;
        padding: 6px 8px;
        font-weight: 600;
        color: var(--color-text-soft);
        background: var(--color-hover);
        border-radius: var(--radius-xs);
        cursor: pointer;
        user-select: none;
        font-size: 14px;
    }

    .node-label:hover {
        background: var(--color-border);
    }

    .expand-icon {
        margin-right: 4px;
        color: var(--color-muted);
        width: 14px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    /* 子文件夹样式 */
    .children {
        margin-left: 14px;
        border-left: 1px solid var(--color-border);
        padding-left: 4px;
    }

    .folder-node.subpath > .node-label {
        background: transparent;
        font-weight: 500;
        font-size: 13px;
        padding: 4px 8px;
    }

    .folder-node.subpath > .node-label:hover {
        background: var(--color-surface-soft);
    }

    .file-node {
        display: flex;
        align-items: center;
        min-width: 0;
        padding: 4px 8px 4px 18px;
        cursor: pointer;
        border-radius: var(--radius-xs);
        transition: background 0.1s;
    }

    .file-node:hover {
        background: var(--color-surface-soft);
    }

    .file-node.selected {
        background: var(--color-accent-soft);
        color: var(--color-accent);
    }

    .icon {
        margin-right: 8px;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        color: var(--color-muted);
    }

    .file-info {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 0px;
        min-width: 0;
    }

    .name {
        font-size: 13px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .node-label > .name {
        flex: 1;
        min-width: 0;
    }

    .description {
        font-size: 11px;
        color: var(--color-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    /* Modern UI overrides */
    .tree-node {
        margin: 3px 0;
    }

    .node-label {
        padding: 8px 10px;
        border: 1px solid var(--color-surface-raised);
        border-radius: var(--radius-sm);
        background: var(--color-surface-raised);
        color: var(--color-text-soft);
        box-shadow: var(--shadow-xs);
        transition:
            background var(--transition-fast),
            border-color var(--transition-fast),
            color var(--transition-fast),
            transform var(--transition-fast);
    }

    .node-label:hover {
        background: var(--color-hover);
        border-color: var(--color-border);
        color: var(--color-text);
    }

    .expand-icon {
        color: var(--color-muted);
    }

    .children {
        margin-left: 15px;
        border-left: 1px solid var(--color-border);
    }

    .folder-node.subpath > .node-label {
        background: transparent;
        border-color: transparent;
        box-shadow: none;
    }

    .folder-node.subpath > .node-label:hover {
        background: var(--color-hover);
    }

    .file-node {
        padding: 7px 9px 7px 20px;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        color: var(--color-text-soft);
        transition:
            background var(--transition-fast),
            border-color var(--transition-fast),
            color var(--transition-fast),
            transform var(--transition-fast);
    }

    .file-node:hover {
        background: var(--color-hover);
        border-color: var(--color-border);
        color: var(--color-text);
    }

    .file-node.selected {
        background: var(--color-accent-soft);
        border-color: color-mix(in srgb, var(--color-accent) 18%, transparent);
        color: var(--color-accent-deep);
        box-shadow: inset 3px 0 0 var(--color-accent);
    }

    .icon {
        color: var(--color-muted);
    }

    .name {
        font-weight: 650;
    }

    .description {
        color: var(--color-muted);
    }

    .node-action {
        width: 24px;
        height: 24px;
        min-height: 0;
        display: grid;
        place-items: center;
        flex: 0 0 auto;
        margin-left: 6px;
        padding: 0;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-surface-raised);
        color: var(--color-muted);
        font: inherit;
        font-weight: 800;
        line-height: 1;
        cursor: pointer;
    }

    .node-action:hover {
        border-color: var(--color-accent);
        background: var(--color-accent-soft);
        color: var(--color-accent-deep);
    }
</style>
