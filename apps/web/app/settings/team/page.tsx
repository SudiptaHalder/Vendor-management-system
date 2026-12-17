'use client'

import { useState, useEffect } from 'react'
import MainLayout from '@/components/layout/MainLayout'
import { Users, RefreshCw, Search, Loader2, AlertCircle, UserPlus, KeyRound, X } from 'lucide-react'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'

interface TeamMember {
  id: string
  name: string | null
  email: string
  role: string
  isActive: boolean
  createdAt: string
}

// Must match STAFF_ROLES in apps/api/src/middleware/requireRole.ts
const ROLES: Array<{ value: string; label: string; description: string }> = [
  { value: 'super_admin', label: 'Super Admin', description: 'Everything, including managing admins' },
  { value: 'admin', label: 'Admin', description: 'Everything, including team members and GRN' },
  { value: 'manager', label: 'Manager', description: 'Portal access, no user management or GRN' },
  { value: 'member', label: 'Member', description: 'Portal access, no user management or GRN' },
  { value: 'store', label: 'Store', description: 'Posts GRNs for goods that passed the gate' }
]

const roleLabel = (role: string) => ROLES.find((r) => r.value === role)?.label || role

const roleColors: Record<string, string> = {
  super_admin: 'bg-purple-100 dark:bg-purple-900/30 text-purple-800 dark:text-purple-300',
  admin: 'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300',
  manager: 'bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300',
  store: 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300',
  member: 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200'
}

const emptyForm = { name: '', email: '', password: '', role: 'store' }

export default function TeamMembersPage() {
  const [members, setMembers] = useState<TeamMember[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  const [me, setMe] = useState<{ id?: string; role?: string }>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [formError, setFormError] = useState('')
  const [resetFor, setResetFor] = useState<TeamMember | null>(null)
  const [newPassword, setNewPassword] = useState('')

  const request = async (path: string, options: RequestInit = {}) => {
    const token = localStorage.getItem('token')
    const response = await fetch(`${API}/api/users${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data.success) {
      throw new Error(response.status === 403 && !data.error ? 'Only admins can manage team members' : data.error || 'Request failed')
    }
    return data.data
  }

  const fetchTeamMembers = async () => {
    setLoading(true)
    setError('')
    try {
      setMembers(await request(''))
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    try {
      setMe(JSON.parse(localStorage.getItem('user') || '{}'))
    } catch (e) {}
    fetchTeamMembers()
  }, [])

  const updateMember = async (member: TeamMember, changes: Partial<TeamMember> & { password?: string }) => {
    setSaving(member.id)
    try {
      const updated = await request(`/${member.id}`, { method: 'PUT', body: JSON.stringify(changes) })
      setMembers((prev) => prev.map((m) => (m.id === member.id ? updated : m)))
      return true
    } catch (err: any) {
      alert(err.message)
      return false
    } finally {
      setSaving(null)
    }
  }

  const addMember = async () => {
    setFormError('')
    if (!form.email.trim()) return setFormError('Email is required')
    if (form.password.length < 8) return setFormError('Password must be at least 8 characters')
    setSaving('new')
    try {
      const created = await request('', { method: 'POST', body: JSON.stringify(form) })
      setMembers((prev) => [...prev, created])
      setShowAdd(false)
      setForm(emptyForm)
    } catch (err: any) {
      setFormError(err.message)
    } finally {
      setSaving(null)
    }
  }

  const resetPassword = async () => {
    if (!resetFor) return
    if (newPassword.length < 8) {
      alert('Password must be at least 8 characters')
      return
    }
    if (await updateMember(resetFor, { password: newPassword })) {
      alert(`Password changed for ${resetFor.email}`)
      setResetFor(null)
      setNewPassword('')
    }
  }

  const canManageSuperAdmins = me.role === 'super_admin'
  const roleOptions = ROLES.filter((r) => r.value !== 'super_admin' || canManageSuperAdmins)

  const filteredMembers = members.filter((member) => {
    const term = searchTerm.toLowerCase()
    const matchesSearch = !term || member.name?.toLowerCase().includes(term) || member.email.toLowerCase().includes(term)
    return matchesSearch && (roleFilter === 'all' || member.role === roleFilter)
  })

  const inputClass = 'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent'

  return (
    <MainLayout>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 flex items-center">
            <Users className="mr-2" /> Team Members
          </h1>
          <p className="text-gray-600 dark:text-gray-400 text-sm">Staff who can log in to the admin portal, and what each one can do.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={fetchTeamMembers}
            className="p-2 text-gray-600 dark:text-gray-400 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800"
            aria-label="Refresh"
          >
            <RefreshCw size={18} />
          </button>
          <button
            onClick={() => { setShowAdd(true); setFormError('') }}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 flex items-center text-sm"
          >
            <UserPlus size={16} className="mr-2" /> Add User
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="relative flex-1 min-w-[220px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search name or email..."
            className={`${inputClass} pl-9`}
          />
        </div>
        <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className={`${inputClass} w-auto`} aria-label="Filter by role">
          <option value="all">All Roles</option>
          {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </div>

      {loading ? (
        <div className="flex items-center justify-center h-48">
          <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
        </div>
      ) : error ? (
        <div className="flex items-center text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg px-4 py-3">
          <AlertCircle size={18} className="mr-2" /> {error}
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-800">
              <tr>
                {['Name', 'Email', 'Role', 'Status', 'Added', ''].map((h) => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
              {filteredMembers.map((member) => {
                const isMe = member.id === me.id
                const locked = member.role === 'super_admin' && !canManageSuperAdmins
                return (
                  <tr key={member.id} className={member.isActive ? '' : 'opacity-60'}>
                    <td className="px-4 py-3 text-gray-900 dark:text-gray-100">
                      {member.name || '-'}{isMe && <span className="ml-1 text-xs text-gray-500">(you)</span>}
                    </td>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{member.email}</td>
                    <td className="px-4 py-3">
                      {isMe || locked ? (
                        <span className={`px-2 py-1 text-xs font-medium rounded-full ${roleColors[member.role] || roleColors.member}`}>{roleLabel(member.role)}</span>
                      ) : (
                        <select
                          value={member.role}
                          disabled={saving === member.id}
                          onChange={(e) => updateMember(member, { role: e.target.value })}
                          className="px-2 py-1 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                          aria-label={`Role for ${member.email}`}
                        >
                          {roleOptions.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {isMe || locked ? (
                        <span className="text-xs text-green-600 dark:text-green-400">{member.isActive ? 'Active' : 'Inactive'}</span>
                      ) : (
                        <button
                          disabled={saving === member.id}
                          onClick={() => {
                            if (!member.isActive || confirm(`Deactivate ${member.email}? They won't be able to log in.`)) {
                              updateMember(member, { isActive: !member.isActive })
                            }
                          }}
                          className={`px-2 py-1 text-xs rounded-full ${member.isActive
                            ? 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300'
                            : 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300'}`}
                          title={member.isActive ? 'Click to deactivate' : 'Click to activate'}
                        >
                          {member.isActive ? 'Active' : 'Inactive'}
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{new Date(member.createdAt).toLocaleDateString('en-IN')}</td>
                    <td className="px-4 py-3 text-right">
                      {!locked && (
                        <button
                          onClick={() => { setResetFor(member); setNewPassword('') }}
                          className="p-1 text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 rounded"
                          title="Reset password"
                          aria-label={`Reset password for ${member.email}`}
                        >
                          <KeyRound size={16} />
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
              {filteredMembers.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-10 text-center text-gray-500 dark:text-gray-400">No team members found</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-900 rounded-xl shadow-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Add User</h2>
              <button onClick={() => setShowAdd(false)} className="text-gray-500 hover:text-gray-700" aria-label="Close"><X size={20} /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Name</label>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputClass} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Email (login ID)</label>
                <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={inputClass} placeholder="name@company.com" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Password</label>
                <input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className={inputClass} placeholder="At least 8 characters" autoComplete="new-password" />
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Share this with the user. An admin can reset it here later.</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Role</label>
                <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className={inputClass}>
                  {roleOptions.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{ROLES.find((r) => r.value === form.role)?.description}</p>
              </div>
              {formError && <p className="text-sm text-red-600 dark:text-red-400">{formError}</p>}
            </div>
            <div className="flex justify-end gap-3 mt-6">
              <button onClick={() => setShowAdd(false)} className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800">Cancel</button>
              <button onClick={addMember} disabled={saving === 'new'} className="px-4 py-2 text-sm text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-60 flex items-center">
                {saving === 'new' && <Loader2 size={14} className="mr-2 animate-spin" />} Add User
              </button>
            </div>
          </div>
        </div>
      )}

      {resetFor && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-900 rounded-xl shadow-xl max-w-sm w-full p-6">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-1">Reset Password</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">{resetFor.email}</p>
            <input type="text" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputClass} placeholder="New password (8+ characters)" autoComplete="new-password" />
            <div className="flex justify-end gap-3 mt-5">
              <button onClick={() => setResetFor(null)} className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800">Cancel</button>
              <button onClick={resetPassword} disabled={saving === resetFor.id} className="px-4 py-2 text-sm text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-60">Save</button>
            </div>
          </div>
        </div>
      )}
    </MainLayout>
  )
}
