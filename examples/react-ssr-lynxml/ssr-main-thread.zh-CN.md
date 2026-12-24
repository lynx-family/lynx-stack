# ReactLynx SSR 首屏主线程交互方案

**目标是让用户在后台线程完成 Hydration 之前就能操作首屏，同时避免在客户端主线程再执行一次完整的组件渲染。** 本文讨论 Snapshot 模式下接管已有 SSR 元素树的路径。文中的 MTS 指主线程脚本，BTS 指后台线程脚本。

当前实现采用 **Server 渲染、MTS 绑定、BTS 渲染并接管** 的流程。首屏由 Server 和 BTS 各执行一次完整的组件渲染。MTS 负责运行 Worklet、绑定元素和应用更新。完整的首屏 Snapshot 数据、按业务 key 匹配实例和构建版本校验仍属于后续设计。

## 用户什么时候可以交互

| 阶段         | 已具备的能力                                                              | 仍需等待的工作                                                              |
| ------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| SSR 首屏可见 | 宿主展示已有元素树                                                        | 客户端加载 MTS Bundle，注册 Worklet                                         |
| MTS 绑定完成 | 执行主线程 Ref 回调，响应已绑定的主线程事件，读写 MainThreadRef、修改样式 | 普通 `bindtap` 和 React 状态更新依赖 BTS，首屏 `runOnBackground` 调用先排队 |
| BTS 接管完成 | 普通事件、React 更新和后续增量 patch 可用，匹配成功的延迟调用可以执行     | 未匹配的调用需要单独的取消策略                                              |

这里的 MTS Ready 指首屏绑定完成。静态 XML 只携带数据，函数实现仍由客户端 Bundle 提供。MTS 无需等待 BTS 完成组件渲染，实际提前多少取决于脚本加载、绑定耗时和 BTS 启动时序。

```mermaid
sequenceDiagram
    participant S as Server
    participant H as 宿主
    participant M as MTS
    participant B as BTS
    S->>H: 首屏元素树、Snapshot 标记、Worklet 描述
    H->>H: 展示 SSR 首屏
    par 主线程启动
        H->>M: 加载客户端脚本并注册 Worklet
        M->>H: 查找已有元素，绑定事件、Ref 和手势
    and 后台线程启动
        H->>B: 加载脚本，准备应用数据
    end
    opt 首个 Hydration patch 到达前发生点击
        H->>M: 点击首屏卡片
        M->>H: 更新 Ref 和可见样式
        M->>M: 暂存需要 BTS 执行的调用
    end
    B->>B: 渲染组件树，生成首个 patch
    B->>M: 发送 Hydration patch
    M->>M: 在内存中恢复 SnapshotInstance 树
    M->>H: 绑定已有元素，局部重建不匹配的子树
    M->>B: 派发匹配成功的延迟调用
```

时序图展示了 BTS 较慢的一次启动。BTS 可以和 MTS 并行工作，首屏点击并非 BTS 开始渲染的前置条件。

## 当前实现

### 1. Server 生成首屏绑定数据

[服务端编译脚本](./scripts/compile-server.mjs) 对共享 JSX 启用 JS 目标的 Worklet Transform。Server 与客户端应使用相同的源码和项目相对文件名，并对齐 Snapshot 和 Worklet 编译选项。[服务端渲染入口](./src/server/render.ts) 显式打开绑定数据输出。

```tsx
const xml = renderToLynxXML(<App />, {
  initData,
  enableMainThread: true,
});
```

该选项默认关闭。开启后，[服务端收集逻辑](../../packages/react/runtime/src/server/mainThread.ts) 在过滤宿主属性前提取已编译的事件、Ref 和手势。每次渲染独立分配负数 Ref ID。同一 Ref 在多个绑定中共用 ID，不同卡片各自创建的 Ref 拥有不同 ID。

| 元素标记             | 用途                                                         |
| -------------------- | ------------------------------------------------------------ |
| `data-lynx-snapshot` | 标记模板根的 Snapshot ID，供 BTS 接管时检查结构兼容性        |
| `data-lynx-part`     | 标记模板内的局部元素序号，根元素占用序号 0                   |
| `data-lynx-mts`      | 保存该元素的首屏绑定。当前载荷为 `1:` 前缀加 URI 编码的 JSON |

以[示例中的卡片点击事件](./src/App.tsx)为例，解码后的数据可简化为以下形式。

```json
{
  "main-thread:ref": {
    "_wvid": -1,
    "_type": "main-thread",
    "_initValue": null
  },
  "main-thread:bindtap": {
    "_wkltId": "tap-id",
    "_c": {
      "heroRef": { "_wvid": -1, "_type": "main-thread", "_initValue": null },
      "taps": { "_wvid": -2, "_type": "main-thread", "_initValue": 0 }
    }
  }
}
```

**闭包捕获值和 Ref 初始值对客户端可见。** 只捕获允许下发、可由 JSON 保真表达的数据。函数、Symbol 和非有限数值等可能使渲染抛错，Map、Set 等可能丢失语义。当前没有自动为所有序列化失败的绑定降级。

### 2. MTS 在已有元素上激活交互

[客户端入口](./src/client/index.tsx) 使用 `<background-only>` 包裹应用。[renderPage](../../packages/react/runtime/src/snapshot/lynx/calledByNative.ts) 在宿主声明 SSR 接管且已有 page 时，执行 `setupPage` 和 `bindServerMainThread`，随后走首屏同步流程，跳过应用的主线程渲染。

[首屏绑定逻辑](../../packages/react/runtime/src/snapshot/lifecycle/patch/ssrMainThread.ts) 查询带标记的元素，检查协议版本、属性类型和 Worklet 注册情况。描述无效或包含未注册的 Worklet 时，跳过该元素的整组提前绑定。有效绑定复用 `updateSpread` 的事件、Ref 和手势更新逻辑，最后执行 Ref 队列。

此时 MTS 只按元素 UID 暂存绑定及其上下文。BTS 收到的首屏根下仍没有应用的 Snapshot 子树，因此仍需完整渲染应用。元素 UID 可以区分同一模板的不同宿主节点，但不能识别节点代表的业务对象是否发生了变化。

### 3. BTS 接管并迁移匹配的状态

收到首个 Hydration patch 后，[主线程更新入口](../../packages/react/runtime/src/snapshot/lifecycle/patch/updateMainThread.ts) 按以下顺序处理。

1. `applyHydrationPatchIntoMemory` 在内存中恢复 SnapshotInstance 树，暂缓宿主节点操作。
2. `hydrateSnapshotTreeWithExistingPage` 检查 Snapshot ID、Part 编号和插槽目标。兼容节点调用 `bindElements()` 应用待更新值。不兼容的子树和虚拟化列表走客户端创建路径。
3. 更新事件、Ref 和手势时，用元素 UID 和属性名取回首屏上下文。[hydrateCtx](../../packages/react/runtime/src/worklet-runtime/hydrate.ts) 按匹配的 Worklet 和闭包路径，把已使用的首屏 Ref 关联到 BTS 句柄，并为排队的后台调用补齐执行信息。
4. 同一 Worklet ID 的回调 Ref 复用已挂载的结果并转移清理函数。清理未被接管的绑定，完成页面 Hydration 后派发匹配成功的后台调用。

例如，首屏点击把 `taps.current` 从 0 改到 1。即使 BTS 创建的 Ref 初始值也是 0，匹配成功后仍沿用首屏已修改的值，下一次点击得到 2。该机制只覆盖匹配的 Ref 和调用句柄，不能自动合并 React State 或任意宿主属性。

## 一致性风险与建议

**正确显示最终页面和保留每一次提前交互是两项独立要求。** 局部重建可以修复页面结构，但无法撤销已执行的业务操作。下表右列均为建议，当前实现尚未完整提供这些保证。

| 场景                          | 当前风险                                                                             | 建议处理                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| 列表从 `[A, B]` 变为 `[B, A]` | 动态子节点按位置匹配。同一模板、同一 Worklet ID 下，A 的选中状态或延迟调用可能交给 B | 在父实例和插槽范围内匹配稳定 key。身份不确定时禁止迁移，避免把操作交给另一项    |
| Worklet 读取 React State      | 首屏闭包固定在 Server 渲染时。连续三次提交 `setCount(count + 1)` 可能都写入 1        | 将增量作为意图传给 BTS，在 BTS 回调内使用函数式更新。需要实时状态的操作等待 BTS |
| MTS 修改了动态样式            | BTS 首次应用属性时可能覆盖用户已触发的视觉变化                                       | 补充 Server 动态属性基准，只应用 BTS 相对基准发生的变化，明确冲突时的所有权     |
| 回调 Ref 捕获的参数改变       | 当前按 Worklet ID 去重，旧动画或订阅可能继续使用过期参数                             | 比较相关依赖。发生变化时先清理再挂载，无法撤销的副作用推迟到 BTS                |
| 目标被移除或 Worklet 不再匹配 | 延迟调用缺少对应句柄，队列会跳过该任务，Promise 可能一直未完成                       | 定义取消及拒绝语义。提交订单等不可逆操作应在 BTS 确认对象与参数后执行           |
| Hydration 发生在拖动中        | 更新手势时移除再注册 Detector，可能中断手势                                          | 配置一致时复用 Detector，必要时延后切换，在 Native 上验证                       |
| 设备环境和 Server 假设不同    | 屏宽、主题或安全区等捕获值可能已经失效                                               | 使用客户端可验证的数据。依赖不满足时只展示首屏，推迟相应交互                    |
| XML 与 Bundle 来自不同构建    | 已注册的同名 Worklet 也可能有不同的闭包布局                                          | 提前绑定前校验构建标识和协议版本，失败时整页跳过提前激活                        |

### 建议的三级降级策略

1. **正常恢复**。构建兼容、实例明确、依赖有效时提前绑定。接管后保留匹配的主线程状态。
2. **局部降级**。单个绑定无法序列化或依赖不可靠时，保留对应静态元素，等待 BTS。结构不兼容时仅重建受影响的子树。清理旧 Ref，并明确取消无法匹配的调用。
3. **整页降级**。协议或构建不兼容时，在执行任何首屏回调前跳过 MTS 恢复，沿用静态 SSR 首屏和 BTS 接管流程。若已经产生副作用，只能清理可撤销的部分。

建议优先解决实例错配和延迟调用的归属，再扩大提前激活范围。对于购买、提交等操作，在框架能够确认业务对象和回放语义之前，业务侧应将执行入口留在 BTS。

## 后续演进与取舍

当前按元素携带绑定，主要成本是 XML 增量、属性查询、解码和临时上下文。建议先补充实例标识和必要的动态属性基准，再评估是否值得下发完整的 Snapshot 树。

以 `opacity` 为例，Server 值为 1，用户点击后 MTS 改为 0.5。若 BTS 首次渲染仍为 1，说明声明值未变，可以跳过这次写入，保留 0.5。若 BTS 明确改为 0，则应用 BTS 更新。这个策略需要按属性比较，并处理删除、默认值和样式对象中的局部变化。

完整 Snapshot 方案可以让 MTS 在 BTS 到达前就恢复首屏树，进一步复用现有双线程 Hydration。但它也会增加传输和恢复成本，并改变目前 BTS 基于空根生成 patch 的流程。评估时应同时对比关闭提前绑定、当前按元素绑定和完整 Snapshot 恢复三种路径，记录压缩后体积、首屏可见到首次可响应点击的耗时、主线程绑定耗时、BTS 接管耗时和局部重建比例。

## 验证与复现

按照 [README](./README.md) 构建并启动 Hono 示例，打开 `/?deferBts=1`。该参数只暂停 BTS 首次 `root.render`，客户端脚本仍会加载。

1. 点击顶部卡片，观察透明度变化和 `data-taps="1"`。此时点击普通计数按钮，计数保持为 0。
2. 在浏览器控制台执行以下命令，放行 BTS 首次渲染。

   ```js
   document.querySelector('lynx-view').sendGlobalEvent('startBts', []);
   ```

3. 确认普通计数按钮开始生效。再次点击顶部卡片，预期 `data-taps="2"`。

已有验证覆盖 [Server 序列化与请求隔离](../../packages/react/runtime/__test__/server/server.test.tsx)、[Ref 迁移和延迟调用](../../packages/react/runtime/__test__/snapshot/ssrMainThread.test.js)、[节点复用与局部回退](../../packages/react/runtime/__test__/snapshot/hydrateExistingElements.test.jsx)及 [Chromium 延迟 BTS 接管](../../packages/web-platform/web-core-e2e/tests/reactlynx-server-hono.spec.ts)。Web 的 Gesture Detector 接口目前为空实现，手势注册单测不能证明 Native 连续拖动不会中断。列表重排、失配调用取消、动态属性冲突和跨构建兼容性仍需专项验证。
