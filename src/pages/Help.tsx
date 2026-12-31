import { BookOpen, ShieldCheck, MousePointer2, AlertCircle, CheckCircle2 } from "lucide-react";

/** 使用说明：为什么这样设计 + 各模块速查（写在软件里，避免以后忘了原因） */
export default function Help() {
  const section = (title: string, icon: React.ReactNode, children: React.ReactNode) => (
    <section className="mb-5">
      <div className="mb-2 flex items-center gap-2">
        <span style={{ color: "var(--accent)", display: "flex" }}>{icon}</span>
        <span style={{ fontSize: 13.5, fontWeight: 800, color: "var(--text)" }}>{title}</span>
      </div>
      <div className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--line)", fontSize: 12.5, lineHeight: 1.9, color: "var(--text-dim)" }}>
        {children}
      </div>
    </section>
  );

  const row = (k: string, v: string, ok = true) => (
    <div className="flex items-start gap-2 py-1" style={{ borderBottom: "1px dashed var(--line)" }}>
      <span style={{ color: ok ? "var(--ok)" : "var(--danger)", marginTop: 4, display: "flex" }}>
        {ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
      </span>
      <span style={{ flex: "0 0 150px", fontWeight: 600, color: "var(--text)" }}>{k}</span>
      <span style={{ flex: 1 }}>{v}</span>
    </div>
  );

  return (
    <div className="flex h-full flex-col" style={{ background: "var(--bg)" }}>
      <div className="flex items-center gap-2 px-5 py-3 shrink-0"
        style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)" }}>
        <BookOpen size={15} style={{ color: "var(--accent)" }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>使用说明</span>
        <span style={{ fontSize: 11, color: "var(--faint)" }}>为什么这样设计 · 各模块怎么用</span>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto" style={{ maxWidth: 780 }}>

          {section("一分钟上手", <ShieldCheck size={14} />, (
            <>
              1. <b>设置</b> 里填自己的模型 Key
              <br />
              2. <b>通讯录</b> 点「提取全部联系人」，再点「AI 分类」打标签
              <br />
              3. <b>数字分身</b> 填 9 张卡（价格、服务、拒绝清单、语言指纹）
              <br />
              4. <b>微信私助</b> 打开开关 → 客户发消息后自动进「待处理」
            </>
          ))}

          {section("微信 AI 私助：为什么是「零鼠标」设计", <MousePointer2 size={14} />, (
            <>
              微信没有开放接口，只能靠系统的「辅助功能」去读界面。
              <b>读</b>没问题，但<b>切会话必须真的用鼠标点</b>——这就会和你的鼠标抢。
              <br /><br />
              所以助手的做法是：<b>只读，不动鼠标</b>。
              <div className="mt-2">
                {row("发现新消息", "只读会话列表的未读标记 + 每 10 秒读一次你当前打开的会话", true)}
                {row("读对话", "只读你已经在微信里打开的那个会话", true)}
                {row("生成回复", "用你的数字分身和语言风格，一次三条", true)}
                {row("发送", "把文字写进微信输入框并回车，不移动鼠标", true)}
                {row("自动切换会话", "不做——切会话要点鼠标，会抢你的操作", false)}
                {row("滚动会话列表", "不做——滚动也是鼠标事件", false)}
              </div>
              <p className="mt-2" style={{ fontSize: 11.5, color: "var(--faint)" }}>
                代价：点「读并回」时如果微信当前不是这个客户，会提示你先在微信点开他。多一次点击，换来绝不打断你。
              </p>
            </>
          ))}

          {section("它自动回复谁 / 不回复谁", <CheckCircle2 size={14} />, (
            <div>
              {row("会回复", "标签为客户 / 朋友 / 家人 / 其他的联系人", true)}
              {row("不回复", "同行的、服务商、未分类的人", false)}
              {row("永不回复", "群聊（一条都不碰）", false)}
              {row("严格模式", "设置里可勾「只回客户标签」", true)}
            </div>
          ))}

          {section("各模块一句话", <BookOpen size={14} />, (
            <div>
              {row("作战台", "今天该跟谁、该推谁，一屏看完")}
              {row("微信回复", "读当前对话 → AI 起草三条 → 你点发送")}
              {row("微信私助", "盯着客户来消息，自动准备好回复")}
              {row("通讯录", "从微信提取联系人 + AI 分类打标签")}
              {row("群运营", "群分析找机会 + 朋友圈排期与自动发布")}
              {row("智能体", "六个岗位，各有自己的作战台")}
              {row("数字分身", "把产品、价格、说话方式喂给 AI")}
              {row("备忘本", "随手记，置顶排最前")}
              {row("风合手绘", "把口播稿做成手绘动画视频")}
              {row("风合剪辑", "一句话指挥剪辑、加字幕、拼接、片头片尾")}
              {row("代码工作台", "项目文件树 + 编辑器 + 预览 + 运行")}
            </div>
          ))}

          {section("常见问题", <AlertCircle size={14} />, (
            <div>
              {row("提示桥接失败", "微信要先登录；系统设置→隐私与安全性→辅助功能 里勾选 WxBridge；再点「重新连接」")}
              {row("生成的网页/视频找不到", "项目文件都在 FengheWorkspace/dev_projects/ 里，看板上有「打开文件夹」；生成的视频在 outputs/")}
              {row("私助没有反应", "① 助手开关是否打开 ② 客户是否有未读（被你在微信点开过就读不到了）③ 时间窗是否在范围内")}
              {row("自动发送不发", "自动发送受时间窗 + 每日上限约束；先确认开关和时间窗")}
              {row("朋友圈自动发布失败", "发布过程中微信要保持在最前台，约 20 秒，期间别动鼠标键盘")}
            </div>
          ))}

          {section("设计边界（重要）", <ShieldCheck size={14} />, (
            <>
              · <b>不自动加好友</b>：只生成开场白，你自己去加
              <br />
              · <b>不批量群发</b>：没有这个功能，也没有这个打算
              <br />
              · <b>不替你承诺</b>：AI 不许编价格、不许保证效果、不谈命理
              <br />
              · <b>数据全在本机</b>：通讯录、知识库、发送记录都在你自己的电脑上
              <br />
              · 任何会改变外部世界的动作（发消息、发朋友圈），都要经过人点一下
              <br />
              · <b>AI 写的话全都能改</b>：作战台、群运营、朋友圈、每日问候、回复助手，点文字直接编辑，发出去的是你改后的版本
            </>
          ))}

        </div>
      </div>
    </div>
  );
}
