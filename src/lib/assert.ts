/**
 * 穷尽性守卫。
 *
 * 给联合类型加了新成员却忘了在 switch 里加 case，界面上表现为一片空白、
 * 或者一个没有图标的标签 —— 没有报错、没有提示，只能靠人肉发现。
 * 这个函数把那件事提前到编译期：只要 switch 没覆盖全，传进来的就不是 never，
 * `tsc` 当场报错。
 */
export function assertNever(x: never): never {
  throw new Error(`未处理的取值：${JSON.stringify(x)}`);
}
