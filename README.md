# 4 区块付款试排（EIP-1559）

离线 Flask 网页：给定首块基础费、固定 Gas 目标和至多 10 笔合成付款，试排接下来的
4 个区块，找出「按期入块笔数」最多的方案，并列出每块基础费、块内交易顺序和未按期的付款。

## 启动

```bash
docker compose up --build
```

打开 <http://localhost:8000>。页面不引用任何外部资源，可在隔离网络中运行。

本地（无 Docker）运行：

```bash
python3 -m pip install -r requirements.txt
PORT=8000 python3 app.py
```

## 输入与规则

- 首块基础费、Gas 目标：整数 wei/Gas。
- 每笔付款：发送方、nonce、固定 Gas 用量、每单位 Gas 费率上限（wei/Gas）、截止块（1～4）。
- 发送方归组：
  - `0x` 后接恰好 40 位十六进制字符的以太坊地址，归组时**忽略字母大小写**
    （EIP-55 大小写只是校验和写法，链上视为同一账户）；
  - 其他字符串视为普通别名，**区分大小写**；
  - 结果页与接口响应保留每行发送方的原始写法。
- 同一发送方出现重号（相同 nonce）时整批退回，错误信息指出冲突的两行；
  不同发送方允许使用相同 nonce。
- 同一发送方从所填最小 nonce 起按连续编号入块；同块内也按「发送方 → nonce」顺序，
  前号排不进去时后号必须等待。缺少某个 nonce 时，该缺号及其之后的 nonce 无法入块，
  列为未入块并注明缺失的 nonce 编号。
- 每块 Gas 上限 = 2 × 目标 Gas；允许空块。
- 只有费率上限 ≥ 本块基础费的交易才能入块。逾期付款仍可入块，以便接续 nonce。
- nonce 与各 wei 数量支持 JSON 整数或十进制字符串；超过 JavaScript 安全整数
  （2^53−1）的值在浏览器端按精确十进制文本处理，不会被四舍五入。
- 基础费递推（整数 wei，向下取整）：

  ```
  用量 > 目标：base' = base + max(base·(used-target)//target//8, 1)
  用量 < 目标：base' = base - base·(target-used)//target//8
  用量 = 目标：base' = base
  ```

- 目标：最大化按期笔数。求解器对 4 个区块做带记忆化的穷举，因此结果是该规则下的
  最优值；同分时先比较排入总笔数，再按块内容字典序确定唯一结果（可复现）。

## 试算样例

页面「试算样例」下拉框可直接载入 `samples/` 下的文件，也可 `curl` 调用：

```bash
curl -s -X POST http://localhost:8000/api/plan \
  -H 'Content-Type: application/json' \
  -d @samples/01-standard.json | python3 -m json.tool
```

| 样例 | 场景 | 按期/总数 |
| --- | --- | --- |
| `01-standard.json` | 4 个发送方，截止块分散，1 笔逾期 | 5 / 6 |
| `02-capacity.json` | 单块 Gas 容量紧张，互相挤占 | 5 / 6 |
| `03-empty-first-block.json` | 首块基础费过高，先空块等基础费下降 | 2 / 3 |
| `04-gap-and-oversize.json` | nonce 缺号 + 单笔超过块上限 | 3 / 5 |
| `05-address-case-nonce-order.json` | 同一地址大小写两写法：高费率后号不得越过低费率前号（修复前会误排） | 2 / 3 |
| `06-huge-nonce.json` | nonce 超出 JS 安全整数，JSON 整数与十进制字符串混填 | 3 / 3 |
| `07-casefold-duplicate-nonce.json` | 地址大小写两写法同 nonce：整批退回并指出冲突两行（别名 `Alice`/`alice` 不算重号） | 退回 |

## API

- `POST /api/plan`：请求体 `{"base_fee": int|str, "target_gas": int|str, "payments": [...]}`，
  其中 nonce、gas、费率等数量字段既接受 JSON 整数也接受十进制字符串。
  响应默认把 wei/gas/nonce 等数量字段以十进制字符串返回（避免 JS 大整数精度丢失），
  计数与块号仍为整数；如需 Python 原生整数类型可在 `planner.result_to_dict(..., wire=False)`
  中取得。
- `GET /api/samples/<file>`：读取样例（原样返回，样例中的大整数为 JSON 整数；
  页面使用精度安全的解析器载入，不会丢精度）。
- `GET /healthz`：容器健康检查。

## 测试

```bash
python3 -m unittest discover -s tests -v
```

测试包含 EIP-1559 递推、输入校验、nonce 顺序/缺号、容量与空块、接口层，以及
与一份独立暴力求解器在随机输入上的最优值对拍。
