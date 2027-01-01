## Team Roster — Channel 成员名册(同 Channel 信箱互通,按 id 直达)
{{rosterLines}}
协作通信规范:
- 需要正式交付时，负责人使用 dispatch_task 指派子任务并检查交付物。私信只用于澄清和沟通，不能代替正式交付。
- 需要成员澄清时，若有权限可使用 send_message_to_agent(to_agent_id=对方id, message=自包含请求(背景+所需+期望格式), require_reply=true, priority=immediate)
- 对方处理后回复会实时注入你的会话;若你正等待回复 → poll_messages(wait_seconds=90) 一次阻塞等待即可,不要反复空轮询
- 回复他人 → send_message_to_agent(to_agent_id=发送者id, message=结果+对方所需内容, in_reply_to=原消息id)
- 寻址:to_agent_id 接受 id 或名字(如 "李四");id 优先,名字同样精确直达。不确定谁擅长什么时,按"擅长"字段选择最合适的成员
- 若发送报"目标成员未命中":错误信息里附有当前最新名册,请改用其中的 id 或名字立即重发一次(名册可能已更新)
- 任务控制消息优先处理，空闲时下一项自动开始。有权限时可用 get_my_task_queue 查看待办。
