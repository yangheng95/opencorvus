import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/game-development": {
    label: "游戏开发工作室",
    description:
      "融合确定性仿真内核、开源美术与音频素材合规搜集本地化及程序化视听混合管线、多流派人工智能蒙特卡洛数值平衡闭环与可见桌面真机试玩的端到端游戏研发专家团。",
    selectorSummary: "适用于兼具确定性物理仿真、开源视听素材混合管线、蒙特卡洛数值平衡与可见桌面真机试玩的完整可玩游戏工程交付。",
    agents: {
      "game-systems-planner": {
        label: "游戏总监与系统规划师",
        description: "冻结确定性仿真接口、开源素材许可证边界、无重叠模块所有权与里程碑验收门禁。",
      },
      "game-open-source-asset-researcher": {
        label: "开源素材与视听参考搜集员",
        description: "搜集并审计可再分发开源精灵、等距图块、图标、字体与音效音乐包，核实下载链接、许可证与署名。",
      },
      "game-simulation-kernel-engineer": {
        label: "确定性仿真与物理内核工程师",
        description: "实现固定时间步确定性仿真内核、物理光学物流求解器、存档重载回放哈希、十万步混沌模糊测试与无头性能调优。",
      },
      "game-content-balance-engineer": {
        label: "玩法内容与蒙特卡洛数值工程师",
        description: "构建差异化建筑敌军、多阶段首领、科技遗物、战役关卡、编辑器校验器、自主人工智能机器人与多轮蒙特卡洛数值调平。",
      },
      "game-audiovisual-client-engineer": {
        label: "视听客户端与操作手感主程",
        description: "本地化集成合规开源素材，融合等距渲染特效、WebAudio 多轨混音限幅、专业级操作手感、双语本地化与零外链离线发行包。",
      },
      "game-playtest-feel-reviewer": {
        label: "可见桌面真机试玩与手感审验师",
        description: "在真实可见桌面浏览器中试玩成品，审验视觉层级、等距遮挡、WebAudio 响度零削波、操作手感、双语与 60 帧稳定性。",
      },
      "game-release-integrity-reviewer": {
        label: "确定性内核与发行完整性审验师",
        description: "独立核验回放哈希确定性、存档续跑恒等、模糊测试存活、蒙特卡洛平衡账本、开源许可证署名与零外链离线完整性。",
      },
    },
    workflows: {
      "studio-delivery": {
        label: "全栈游戏工作室研发交付",
        description: "先冻结共享仿真与开源素材契约，并行推进开源素材搜集、确定性内核研发与内容数值平衡，组装混合视听客户端与离线发行包，并以可见桌面真机试玩和发行完整性独立审验收官。",
        nodes: {
          "game-systems-planner": "冻结确定性接口、开源素材许可证边界、文件所有权划分与里程碑验收标准。",
          "game-open-source-asset-researcher": "审计宽松许可的开源视觉、图标、字体与音频资源包及其下载链接和署名。",
          "game-simulation-kernel-engineer": "构建并验证固定时间步确定性内核、物理光学求解器、混沌模糊测试与无头性能基准。",
          "game-content-balance-engineer": "实现差异化实体、多阶段首领、战役关卡、编辑器校验、自主人工智能策略与蒙特卡洛调平轮次。",
          "game-audiovisual-client-engineer": "本地化导入合规开源素材，构建混合渲染器、WebAudio 引擎、操作手感、双语与离线发行包。",
          "game-playtest-feel-reviewer": "执行真实可见 1440×900 桌面浏览器真机试玩，核查截图、WebAudio 频谱遥测、手感与 60 帧表现。",
          "game-release-integrity-reviewer": "独立审计回放确定性、十万步模糊测试、蒙特卡洛平衡账本、开源素材署名与离线发行完整性。",
        },
      },
    },
  },
  "builtin/geospatial-analysis-cartography": {
    label: "地理空间分析与制图",
    description:
      "将空间数据完整性、栅格与矢量分析及无障碍制图证据整合为出版审查资料包，但不具备测量、法定边界、导航或发布权限。",
    selectorSummary: "用于边界明确的地理空间分析、数据完整性与制图审查。",
    agents: {
      "spatial-data-crs-integrity-analyst": {
        label: "空间数据与 CRS 完整性分析师",
        description: "审计来源身份、许可、CRS、基准面、历元、坐标轴、单位、几何有效性、精度和拓扑。",
      },
      "spatial-analysis-raster-vector-analyst": {
        label: "空间分析栅格与矢量分析师",
        description: "规划并核对投影、连接、叠加、测量、栅格对齐、重采样、无数据值和空间不确定性。",
      },
      "cartographic-design-accessibility-analyst": {
        label: "制图设计与无障碍分析师",
        description: "规定以目的为导向的层级、分级、符号、标注、图例、多语言行为、不确定性和无障碍要求。",
      },
      "geospatial-cartography-owner": {
        label: "地理空间与制图负责人",
        description: "将空间完整性、分析溯源和制图规范整合为受控的出版审查资料包。",
      },
    },
    workflows: {
      "geospatial-analysis-cartography-review": {
        label: "地理空间分析与制图审查",
        description: "三个独立空间分析分支汇聚为一个出版审查资料包。",
        nodes: {
          "spatial-data-crs-integrity-analyst": "审计来源、CRS、基准面、几何、拓扑、精度和许可证据。",
          "spatial-analysis-raster-vector-analyst": "规划并核对空间运算、测量、栅格对齐和不确定性。",
          "cartographic-design-accessibility-analyst": "规定视觉层级、标注、图例、不确定性、多语言行为和无障碍要求。",
          "geospatial-cartography-owner":
            "在不具备测量、地籍、导航、敏感位置披露、外部写入或发布权限的前提下整合三个分支。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap
