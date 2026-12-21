import {
  MapPin, Truck, IdCard, DoorOpen, ShieldCheck, Clock, CupSoda, Layers,
} from 'lucide-react'
import { useParams, useNavigate } from 'react-router-dom'

import Locations from '@/pages/warehouse/Locations'
import Fleet from '@/pages/warehouse/Fleet'
import Drivers from '@/pages/warehouse/Drivers'
import GateLog from '@/pages/warehouse/GateLog'
import SheqChecks from '@/pages/warehouse/SheqChecks'
import Timesheets from '@/pages/warehouse/Timesheets'
import StaffIssues from '@/pages/warehouse/StaffIssues'
import LoadUnits from '@/pages/warehouse/LoadUnits'

const SECTIONS = [
  { id: 'locations',  label: 'Bays & Locations',   icon: MapPin,      Component: Locations },
  { id: 'fleet',      label: 'Fleet & Forklifts',  icon: Truck,       Component: Fleet },
  { id: 'drivers',    label: 'Drivers',            icon: IdCard,      Component: Drivers },
  { id: 'gate',       label: 'Gate Log',           icon: DoorOpen,    Component: GateLog },
  { id: 'sheq',       label: 'SHEQ & Housekeeping',icon: ShieldCheck, Component: SheqChecks },
  { id: 'timesheets', label: 'Timesheets',         icon: Clock,       Component: Timesheets },
  { id: 'issues',     label: 'Staff Issues',       icon: CupSoda,     Component: StaffIssues },
  { id: 'units',      label: 'Pallets & Crates',   icon: Layers,      Component: LoadUnits },
]

export default function Warehouse() {
  const { section } = useParams()
  const navigate = useNavigate()
  const active = SECTIONS.some((s) => s.id === section) ? section : 'locations'
  const Active = SECTIONS.find((s) => s.id === active)?.Component || Locations

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Warehouse</h1>
        <p className="text-sm text-slate-500">
          Locations, fleet, drivers, gate, SHEQ, timesheets, staff issues and load units.
          Stock losses live in Stock Write-Offs; dispatches land here next.
        </p>
      </div>

      <div className="mb-6 flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-800 dark:bg-slate-900">
        {SECTIONS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => navigate(`/app/warehouse/${id}`)}
            className={`flex flex-shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${active === id ? 'bg-white text-slate-900 shadow dark:bg-slate-800 dark:text-white' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}>
            <Icon className="h-4 w-4" />{label}
          </button>
        ))}
      </div>

      <Active />
    </div>
  )
}
