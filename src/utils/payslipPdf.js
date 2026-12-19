import jsPDF from 'jspdf'

// Zimbabwe-standard payslip: bordered A4 page, employer header, employee
// identity block (Employee Id / Department / Date of Joining / Bank on the
// left; Name / Designation / National ID / Account on the right), then the
// two-column Earnings | Deductions table, totals, net pay and signature
// lines -- the layout Zimbabwean employers issue (TVS&H / manufacturing
// house style). One slip per page; the bulk builder pages through a run.
//
// Pure functions like receiptPdf.js -- everything the slip needs comes in
// via { entry, run, employee, business } so this has no store access.

const PAGE_W = 210
const PAGE_H = 297
const MARGIN = 16
const CONTENT_W = PAGE_W - MARGIN * 2

const num = (v) => {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : 0
}
const money = (v) => num(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Itemised lines stored on payroll_entries; legacy runs have neither, so
// fall back to the summary columns, the payslip still reads correctly.
const earningsLines = (entry) =>
  Array.isArray(entry.earnings) && entry.earnings.length
    ? entry.earnings
    : [{ label: 'Basic Salary', amount: entry.gross_pay }]

const deductionsLines = (entry) => {
  const lines = [
    { label: 'PAYE', amount: entry.paye },
    { label: 'NSSA', amount: entry.nssa },
  ]
  if (Array.isArray(entry.deductions) && entry.deductions.length) lines.push(...entry.deductions)
  else if (num(entry.other_deductions)) lines.push({ label: 'Other Deductions', amount: entry.other_deductions })
  return lines.filter((l) => l.label && (num(l.amount) || ['PAYE', 'NSSA'].includes(l.label)))
}

function drawPayslip(doc, { entry, run, employee = {}, business = {} }) {
  const box = { x: MARGIN, y: MARGIN, w: CONTENT_W, h: PAGE_H - MARGIN * 2 }
  doc.setDrawColor(60)
  doc.setLineWidth(0.6)
  doc.rect(box.x, box.y, box.w, box.h)

  const cx = PAGE_W / 2
  let y = box.y + 10

  // ── Employer header ──
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.text(String(business.name || ''), cx, y, { align: 'center' })
  y += 6
  const contact = [business.address, business.phone].filter(Boolean).join('   ')
  if (contact) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.text(contact, cx, y, { align: 'center' })
    y += 5
  }
  y += 3
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text(`Payslip for the period of ${run.period_label || ''}`, cx, y, { align: 'center' })
  y += 4
  doc.setLineWidth(0.3)
  doc.line(box.x, y, box.x + box.w, y)
  y += 8

  // ── Employee identity block, two label:value columns ──
  const leftPairs = [
    ['Employee Id', employee.employee_no || '-'],
    ['Department', employee.department || '-'],
    ['Date Of Joining', employee.date_of_joining || '-'],
    ['Bank Name, Branch', [employee.bank_name, employee.bank_branch].filter(Boolean).join(', ') || '-'],
  ]
  const rightPairs = [
    ['Name', employee.name || entry.employee_name || '-'],
    ['Designation', employee.job_title || '-'],
    ['National ID', employee.national_id || '-'],
    ['Bank Acct Number', employee.bank_account_no || '-'],
  ]
  const LABEL_W = 40
  const COL2_X = box.x + box.w / 2 + 4
  doc.setFontSize(9)
  leftPairs.forEach(([label, value], i) => {
    const yy = y + i * 6
    doc.setFont('helvetica', 'normal')
    doc.text(label, box.x + 6, yy)
    doc.text(`:  ${value}`, box.x + 6 + LABEL_W, yy)
  })
  rightPairs.forEach(([label, value], i) => {
    const yy = y + i * 6
    doc.setFont('helvetica', 'normal')
    doc.text(label, COL2_X, yy)
    doc.text(`:  ${value}`, COL2_X + LABEL_W, yy)
  })
  y += leftPairs.length * 6 + 3
  doc.line(box.x, y, box.x + box.w, y)
  y += 2

  // ── Earnings | Deductions table ──
  const col = {
    eLabel: box.x + 6,
    eAmt: box.x + box.w / 2 - 10,
    dLabel: box.x + box.w / 2 + 6,
    dAmt: box.x + box.w - 10,
  }
  const ROW_H = 6
  y += ROW_H
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.text('Earnings', col.eLabel, y)
  doc.text('Amount', col.eAmt, y, { align: 'right' })
  doc.text('Deductions', col.dLabel, y)
  doc.text('Amount', col.dAmt, y, { align: 'right' })
  y += 1.5
  doc.line(box.x, y, box.x + box.w, y)
  y += ROW_H - 1

  const earn = earningsLines(entry)
  const ded = deductionsLines(entry)
  const rows = Math.max(earn.length, ded.length)
  doc.setFont('helvetica', 'normal')
  for (let i = 0; i < rows; i++) {
    const e = earn[i]
    const d = ded[i]
    if (e) {
      doc.text(String(e.label), col.eLabel, y)
      doc.text(money(e.amount), col.eAmt, y, { align: 'right' })
    }
    if (d) {
      doc.text(String(d.label), col.dLabel, y)
      doc.text(money(d.amount), col.dAmt, y, { align: 'right' })
    }
    y += ROW_H
  }
  // Vertical rule separating the two halves + closing line
  const midX = box.x + box.w / 2
  doc.line(midX, y - rows * ROW_H - ROW_H + 1.5, midX, y)
  doc.line(box.x, y, box.x + box.w, y)

  // ── Totals ──
  y += ROW_H
  doc.setFont('helvetica', 'bold')
  doc.text('Total Earnings', col.eLabel, y)
  doc.text(money(entry.gross_pay), col.eAmt, y, { align: 'right' })
  doc.text('Total Deductions', col.dLabel, y)
  const totalDed = num(entry.paye) + num(entry.nssa) + num(entry.other_deductions)
  doc.text(money(totalDed), col.dAmt, y, { align: 'right' })
  y += 2
  doc.line(box.x, y, box.x + box.w, y)

  // ── Net pay ──
  y += ROW_H + 3
  doc.setFontSize(11)
  doc.text('Net Pay', col.eLabel, y)
  doc.text(money(entry.net_pay), col.eAmt, y, { align: 'right' })
  y += 3
  doc.setFont('helvetica', 'italic')
  doc.setFontSize(8)
  doc.text(`(All figures in ${business.currency || 'USD'})`, cx, y, { align: 'center' })

  // ── Pay date / signature lines pinned near the bottom ──
  const sigY = box.y + box.h - 22
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  if (run.pay_date) doc.text(`Pay Date: ${run.pay_date}`, box.x + 6, sigY - 8)
  doc.line(box.x + 10, sigY, box.x + 80, sigY)
  doc.line(box.x + box.w - 80, sigY, box.x + box.w - 10, sigY)
  doc.text("Employer's Signature", box.x + 10, sigY + 4)
  doc.text("Employee's Signature", box.x + box.w - 80, sigY + 4)
}

const safeName = (s) => String(s || 'payslip').replace(/[^\w.-]+/g, '_')

// Single slip -> triggers a browser download.
export function downloadPayslipPdf(entry, run, employee, business) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  drawPayslip(doc, { entry, run, employee, business })
  doc.save(`payslip_${safeName(entry.employee_name)}_${safeName(run.period_label)}.pdf`)
}

// Whole run -> one PDF, one page per employee.
export function downloadPayslipsPdf(entries, run, staffById, business) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  entries.forEach((entry, i) => {
    if (i > 0) doc.addPage()
    drawPayslip(doc, { entry, run, employee: staffById?.[entry.user_id] || { name: entry.employee_name }, business })
  })
  doc.save(`payslips_${safeName(run.period_label)}.pdf`)
}
