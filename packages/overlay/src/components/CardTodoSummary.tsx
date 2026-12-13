import type { TodoSummary } from "../utils/card-tree"
import { TodoProgress } from "./TodoProgress"

export function CardTodoSummary(props: { summary: TodoSummary }) {
  return <TodoProgress summary={props.summary} variant="card" />
}
