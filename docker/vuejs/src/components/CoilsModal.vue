<template>

<div v-if="open" class="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
  <div class="bg-white rounded-xl w-full max-w-4xl mx-4 flex flex-col max-h-[80vh]">

    <!-- HEADER -->
    <div class="p-5 border-b flex justify-between items-center">
      <div>
        <h2 class="text-lg font-semibold text-gray-800">Coils</h2>
        <p class="text-sm text-gray-500">{{ machine?.name }}</p>
      </div>
      <button @click="close" class="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
    </div>

    <!-- BODY -->
    <div class="overflow-y-auto flex-1">

      <div v-if="loading" class="p-8 text-center text-gray-500 text-sm">
        Loading coils...
      </div>

      <div v-else-if="coils.length === 0" class="p-8 text-center text-gray-400 text-sm space-y-3">
        <p>No coils yet. They are created automatically on the first sale of each item.</p>
        <div v-if="copySources.length" class="flex justify-center items-center gap-2">
          <select
            value=""
            @change="copyFrom($event.target.value)"
            class="border rounded px-2 py-1 text-sm text-gray-700"
          >
            <option disabled value="">Copy coils from machine…</option>
            <option v-for="m in copySources" :key="m.id" :value="m.id">
              {{ m.name }} ({{ m.coils.length }})
            </option>
          </select>
        </div>
      </div>

      <table v-else class="w-full text-sm">

        <thead class="bg-gray-50 sticky top-0">
          <tr class="text-left text-gray-600">
            <th class="p-3 w-16">#</th>
            <th class="p-3">Product</th>
            <th class="p-3 w-28">Price</th>
            <th class="p-3 w-20">Cap.</th>
            <th class="p-3 w-32 text-center">Stock</th>
            <th class="p-3 w-20 text-center">Refill</th>
            <th class="p-3 w-8"></th>
          </tr>
        </thead>

        <tbody>
          <tr
            v-for="(coil, index) in coils"
            :key="coil.key"
            class="border-t hover:bg-gray-50"
          >
            <td class="p-3 font-mono text-gray-700">{{ coil.item_number ?? '—' }}</td>

            <td class="p-3">
              <select
                v-model="coil.product_id"
                @change="coil.item_price = productById(coil.product_id)?.price ?? null"
                class="w-full border rounded px-2 py-1 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-300"
              >
                <option :value="null">— unassigned —</option>
                <option v-for="p in products" :key="p.id" :value="p.id">
                  {{ p.name }}{{ p.deleted_at ? ' (discontinued)' : '' }}
                </option>
              </select>
            </td>

            <td class="p-3">
              <input
                v-model.number="coil.item_price"
                type="number"
                step="0.01"
                min="0"
                placeholder="Price"
                class="w-full border rounded px-2 py-1 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-300"
              />
            </td>

            <td class="p-3">
              <input
                v-model.number="coil.capacity"
                type="number"
                min="1"
                class="w-full border rounded px-2 py-1 text-sm text-gray-700"
              />
            </td>

            <td class="p-3 text-center">
              <div class="flex flex-col items-center gap-1">
                <span :class="level(coil).badge" class="text-xs font-semibold px-2 py-0.5 rounded-full">
                  {{ coil.current_stock ?? 0 }} / {{ coil.capacity || 0 }}
                </span>
                <div class="w-24 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                  <div :class="level(coil).bar" :style="{ width: pct(coil) + '%' }" class="h-full rounded-full transition-all"/>
                </div>
              </div>
            </td>

            <td class="p-3 text-center">
              <button
                @click="refill([coil])"
                :disabled="!canRefill(coil)"
                class="px-2 py-1 text-xs bg-emerald-600 hover:bg-emerald-500 text-white rounded transition disabled:opacity-30"
              >
                Refill
              </button>
            </td>

            <td class="p-3 text-center">
              <button @click="removeCoil(index)" class="text-red-400 hover:text-red-600 text-lg leading-none" title="Remove coil">&times;</button>
            </td>
          </tr>
        </tbody>

      </table>

    </div>

    <!-- FOOTER -->
    <div class="p-4 border-t flex justify-between items-center">
      <div class="flex gap-2">
        <button
          :disabled="!coils.some(canRefill)"
          @click="refill(coils.filter(canRefill), true)"
          class="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-sm rounded transition disabled:opacity-40"
        >
          Refill All
        </button>
      </div>
      <div class="flex gap-2">
        <button @click="close" class="px-4 py-2 border rounded text-sm text-gray-600 hover:bg-gray-50 transition">
          Cancel
        </button>
        <button
          :disabled="saving || (!coils.length && !removedIds.length)"
          @click="save"
          class="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm rounded transition disabled:opacity-40"
        >
          {{ saving ? 'Saving...' : 'Save' }}
        </button>
      </div>
    </div>

  </div>
</div>

</template>

<script setup>
// Per-machine coil editor. Coils (one per item_number) are created by the sales
// trigger on the first sale of an item, or copied from another machine; the
// number itself is not editable. Refill writes immediately; the rest on Save.
import { ref, computed, watch } from 'vue'
import { supabase } from '@/lib/supabase'
import { lowStockThreshold } from '@/lib/settings'

const props = defineProps({
  open:     { type: Boolean, default: false },
  machine:  { type: Object, default: null },
  // Machines list (with coils) used as "copy from" sources.
  machines: { type: Array, default: () => [] }
})
const emit = defineEmits(['close', 'saved', 'toast'])

const COLUMNS = 'id, item_number, capacity, current_stock, product_id, item_price'

const coils      = ref([])
const removedIds = ref([])
const products   = ref([])
const loading    = ref(false)
const saving     = ref(false)
let nextKey = 0

const copySources = computed(() =>
  props.machines.filter(m => m.id !== props.machine?.id && m.coils?.length)
)

watch(() => props.open, open => { if (open) load() }, { immediate: true })

function toRow(c, keepId = true) {
  return {
    key:           nextKey++,
    id:            keepId ? c.id : null,
    item_number:   c.item_number ?? null,
    capacity:      c.capacity ?? null,
    current_stock: keepId ? (c.current_stock ?? 0) : 0,
    product_id:    c.product_id ?? null,
    item_price:    c.item_price ?? null
  }
}

async function load() {
  coils.value = []
  removedIds.value = []
  loading.value = true

  const [coilsRes, productsRes] = await Promise.all([
    supabase.from('coils').select(COLUMNS).eq('machine_id', props.machine.id)
      .order('item_number', { nullsFirst: false }),
    products.value.length
      ? Promise.resolve({ data: products.value })
      : supabase.from('products').select('id, name, price, deleted_at')
          .order('deleted_at', { ascending: true, nullsFirst: true }).order('name')
  ])

  if (coilsRes.error) console.error('Failed to load coils:', coilsRes.error)
  products.value = productsRes.data ?? []
  coils.value = (coilsRes.data ?? []).map(c => toRow(c))
  loading.value = false
}

function close() { emit('close') }

const productById = id => products.value.find(p => p.id === id)
const canRefill   = c => !!c.id && c.capacity > 0 && c.current_stock !== c.capacity
const blank       = v => (v === '' || v == null ? null : v)

function pct(c) {
  return c.capacity ? Math.round(((c.current_stock ?? 0) / c.capacity) * 100) : 0
}

function level(c) {
  const p = pct(c), t = lowStockThreshold.value
  if (p === 0)    return { badge: 'bg-red-100 text-red-700',       bar: 'bg-red-500' }
  if (p <= t)     return { badge: 'bg-orange-100 text-orange-700', bar: 'bg-orange-400' }
  if (p <= t * 2) return { badge: 'bg-yellow-100 text-yellow-700', bar: 'bg-yellow-400' }
  return            { badge: 'bg-green-100 text-green-700',   bar: 'bg-green-500' }
}

function removeCoil(index) {
  const [coil] = coils.value.splice(index, 1)
  if (coil.id) removedIds.value.push(coil.id)
}

async function copyFrom(machineId) {
  const { data, error } = await supabase.from('coils').select(COLUMNS)
    .eq('machine_id', machineId).order('item_number', { nullsFirst: false })
  if (error) return console.error('Failed to copy coils:', error)
  coils.value.push(...data.map(c => toRow(c, false)))
}

// Refill = stock back to capacity (DB trigger debits the warehouse).
async function refill(list, all = false) {
  const results = await Promise.all(list.map(c =>
    supabase.from('coils').update({ current_stock: c.capacity }).eq('id', c.id)
  ))
  const failed = results.filter(r => r.error)
  if (failed.length) return console.error('Some coils failed to refill:', failed)

  list.forEach(c => { c.current_stock = c.capacity })
  if (all) {
    await supabase.from('machines').update({ refilled_at: new Date().toISOString() }).eq('id', props.machine.id)
  }
  emit('toast', all ? 'All coils refilled' : `Coil ${list[0].item_number} refilled`)
}

function validate() {
  if (coils.value.some(c => blank(c.capacity) != null && !(c.capacity > 0))) {
    return 'Capacity must be greater than 0.'
  }
  return null
}

// One request per kind of change: delete removed, upsert edited, insert new.
async function save() {
  const problem = validate()
  if (problem) return alert(problem)

  saving.value = true
  const machine_id = props.machine.id
  const fields = c => ({
    machine_id,
    item_number: c.item_number,
    capacity:    blank(c.capacity),
    product_id:  c.product_id ?? null,
    item_price:  blank(c.item_price) ?? 0
  })

  try {
    if (removedIds.value.length) {
      const { error } = await supabase.from('coils').delete().in('id', removedIds.value)
      if (error) throw error
      removedIds.value = []
    }

    const existing = coils.value.filter(c => c.id).map(c => ({ id: c.id, ...fields(c) }))
    if (existing.length) {
      const { error } = await supabase.from('coils').upsert(existing)
      if (error) throw error
    }

    const added = coils.value.filter(c => !c.id).map(fields)
    if (added.length) {
      const { error } = await supabase.from('coils').insert(added)
      if (error) throw error
    }

    emit('saved')
    close()
  } catch (err) {
    console.error('Failed to save coils:', err)
    alert('Failed to save coils: ' + err.message)
  } finally {
    saving.value = false
  }
}
</script>
