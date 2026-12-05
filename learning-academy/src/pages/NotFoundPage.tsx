import { Link } from "react-router-dom"
import { U } from "../i18n/lang"

export function NotFoundPage() {
  return (
    <div>
      <h1><U k="notFound" /></h1>
      <p><Link to="/"><U k="navDashboard" /></Link></p>
    </div>
  )
}
