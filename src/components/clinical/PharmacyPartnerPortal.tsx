import { useState, useEffect, useCallback } from 'react';
import { 
  Pill, Truck, CheckCircle2, ShieldCheck, 
  MapPin, RefreshCw, KeyRound, AlertCircle, ShoppingBag, FileText, UploadCloud, ExternalLink
} from 'lucide-react';
import { 
  pharmacyOrderService, 
  PharmacyOrder,
  PharmacyDocument
} from '../../services/clinical/pharmacyOrderService';
import { MasterDoctorRecord } from '../../services/admin/masterAdminService';
import { processClinicalFileUpload } from '../../services/storage/clinicalStorage';
import { useAuth } from '../../contexts/AuthContext';

export function PharmacyPartnerPortal() {
  const { user, role, partnerPermissions } = useAuth();
  const canFulfill =
    role === 'admin' ||
    partnerPermissions.length === 0 ||
    partnerPermissions.includes('pharmacy:fulfill');
  const canUploadDocs =
    role === 'admin' ||
    partnerPermissions.length === 0 ||
    partnerPermissions.includes('pharmacy:upload');

  const [orders, setOrders] = useState<PharmacyOrder[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<PharmacyOrder | null>(null);
  const [filterType, setFilterType] = useState<'all' | 'delivery' | 'pickup' | 'in_hospital_collection'>('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<string>('all');
  const [otpInput, setOtpInput] = useState('');
  const [courierName, setCourierName] = useState('BlueDart Express');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [docType, setDocType] = useState<PharmacyDocument['docType']>('invoice');
  const [docTitle, setDocTitle] = useState('');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [activeDoctors, setActiveDoctors] = useState<MasterDoctorRecord[]>(() =>
    pharmacyOrderService.getPrescribingDoctors()
  );

  const reloadOrders = useCallback(async () => {
    const list = await pharmacyOrderService.fetchOrdersFromFirestore();
    setOrders(list);
    setActiveDoctors(pharmacyOrderService.getPrescribingDoctors());
    setSelectedOrder(prev => {
      if (!prev && list.length > 0) return list[0];
      if (prev) return list.find(o => o.id === prev.id) || prev;
      return prev;
    });
  }, []);

  useEffect(() => {
    reloadOrders();
    const unsubOrders = pharmacyOrderService.subscribeOrders(() => {
      const list = pharmacyOrderService.getOrders();
      setOrders(list);
      setSelectedOrder(prev => (prev ? list.find(o => o.id === prev.id) || prev : list[0] || null));
    });
    const unsubMaster = pharmacyOrderService.subscribeToMasterUpdates(() => {
      setActiveDoctors(pharmacyOrderService.getPrescribingDoctors());
    });
    const handleItemAvailability = (idx: number, availability: 'available' | 'unavailable' | 'substitute_offered') => {
    if (!selectedOrder) return;
    if (!canFulfill) {
      setToastMessage('Your account lacks the pharmacy:fulfill RBAC permission.');
      return;
    }
    const map: Record<number, 'available' | 'unavailable' | 'substitute_offered'> = {};
    selectedOrder.items.forEach((it, i) => {
      map[i] = i === idx ? availability : (it.availability || 'available');
    });
    const updated = pharmacyOrderService.updateMedicineAvailability(selectedOrder.id, map);
    if (updated) {
      setSelectedOrder({ ...updated });
      setOrders(pharmacyOrderService.getOrders());
      setToastMessage(`Availability updated (${updated.availabilityStatus?.replace(/_/g, ' ') || 'checked'}).`);
      setTimeout(() => setToastMessage(null), 3500);
    }
  };

  return () => {
      unsubOrders();
      unsubMaster();
    };
  }, [reloadOrders]);

  const handleVerifyPickupOtp = () => {
    if (!selectedOrder) return;
    if (!canFulfill) {
      setOtpError('Your account lacks the pharmacy:fulfill RBAC permission.');
      return;
    }
    setOtpError(null);
    const success = pharmacyOrderService.verifyPickupOtp(selectedOrder.id, otpInput.trim());
    if (success) {
      setToastMessage(`OTP Verified! Medicines dispensed to ${selectedOrder.patientName}.`);
      setOtpInput('');
      const list = pharmacyOrderService.getOrders();
      setOrders(list);
      setSelectedOrder(list.find(o => o.id === selectedOrder.id) || null);
      setTimeout(() => setToastMessage(null), 4000);
    } else {
      setOtpError('Invalid pickup OTP. Please cross-check patient code.');
    }
  };

  const handleUpdateDeliveryStatus = (status: PharmacyOrder['status']) => {
    if (!selectedOrder) return;
    if (!canFulfill) {
      setOtpError('Your account lacks the pharmacy:fulfill RBAC permission.');
      return;
    }
    setOtpError(null);
    pharmacyOrderService.updateOrderStatus(selectedOrder.id, status, {
      courierPartner: courierName,
      trackingId: trackingNumber || `BD-${Math.floor(100000 + Math.random() * 900000)}`
    });
    setToastMessage(`Order status updated to: ${status.replace(/_/g, ' ').toUpperCase()}`);
    const list = pharmacyOrderService.getOrders();
    setOrders(list);
    setSelectedOrder(list.find(o => o.id === selectedOrder.id) || null);
    setTimeout(() => setToastMessage(null), 4000);
  };

  const handleUploadPharmacyDoc = async () => {
    if (!selectedOrder || !docFile) return;
    if (!canUploadDocs) {
      setOtpError('Your account lacks the pharmacy:upload RBAC permission.');
      return;
    }
    setIsUploadingDoc(true);
    setOtpError(null);
    try {
      const stored = await processClinicalFileUpload(docFile, {
        userId: user?.uid || 'pharmacist-01',
        patientId: selectedOrder.patientId,
        userName: selectedOrder.patientName,
        title: docTitle.trim() || `${docType.replace(/_/g, ' ')} — ${selectedOrder.id}`,
        reportType: 'Pharmacy Document',
        uploadedByRole: 'pharmacist',
        uploadedById: user?.uid || 'pharmacist-01',
      });
      const updated = pharmacyOrderService.attachOrderDocument(selectedOrder.id, {
        title: docTitle.trim() || docFile.name,
        fileName: stored.name,
        fileUrl: stored.url,
        docType,
        uploadedBy: user?.displayName || user?.email || 'Pharmacist',
      });
      if (updated) {
        setSelectedOrder(updated);
        setOrders(pharmacyOrderService.getOrders());
      }
      setDocFile(null);
      setDocTitle('');
      setToastMessage(`Attached "${stored.name}" to Order #${selectedOrder.id}.`);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err: any) {
      setOtpError(err?.message || 'Failed to upload pharmacy document.');
    } finally {
      setIsUploadingDoc(false);
    }
  };

  const filtered = orders.filter(o => {
    if (filterType === 'all') return true;
    return o.fulfillmentType === filterType;
  });

  const handleItemAvailability = (idx: number, availability: 'available' | 'unavailable' | 'substitute_offered') => {
    if (!selectedOrder) return;
    if (!canFulfill) {
      setToastMessage('Your account lacks the pharmacy:fulfill RBAC permission.');
      return;
    }
    const map: Record<number, 'available' | 'unavailable' | 'substitute_offered'> = {};
    selectedOrder.items.forEach((it, i) => {
      map[i] = i === idx ? availability : (it.availability || 'available');
    });
    const updated = pharmacyOrderService.updateMedicineAvailability(selectedOrder.id, map);
    if (updated) {
      setSelectedOrder({ ...updated });
      setOrders(pharmacyOrderService.getOrders());
      setToastMessage(`Availability updated (${updated.availabilityStatus?.replace(/_/g, ' ') || 'checked'}).`);
      setTimeout(() => setToastMessage(null), 3500);
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn font-ui">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[var(--color-primary-subtle)] text-[var(--color-primary)]">
              Network Pharmacy Partner Console
            </span>
            <span className="text-xs text-[var(--color-muted)]">
              • Master Portal Synced ({activeDoctors.length} Active {activeDoctors.length === 1 ? 'Prescriber' : 'Prescribers'})
            </span>
          </div>
          <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--color-ink)]">
            Prescription Dispensing & Fulfillment Center
          </h2>
          <p className="text-sm text-[var(--color-muted)]">
            Verify counter pickup security codes, manage home delivery courier dispatch, and record medication fulfillment.
          </p>
        </div>

        <button
          onClick={reloadOrders}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-semibold hover:bg-[var(--color-surface-subtle)] min-h-[44px] transition-colors self-start md:self-auto"
        >
          <RefreshCw size={14} /> Refresh Order Stream
        </button>
      </div>

      {toastMessage && (
        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-800 dark:text-emerald-300 text-xs font-medium flex items-center gap-2">
          <CheckCircle2 size={16} className="text-emerald-500 shrink-0" />
          {toastMessage}
        </div>
      )}

      {/* Main Workspace Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Orders Queue (5 Cols) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[var(--color-surface)] border border-[var(--color-line)]">
            <span className="text-xs font-semibold text-[var(--color-muted)]">Fulfillment:</span>
            <div className="flex flex-wrap gap-1">
              {([
                { id: 'all', label: 'All' },
                { id: 'delivery', label: 'Delivery' },
                { id: 'pickup', label: 'Pickup' },
                { id: 'in_hospital_collection', label: 'In-Hospital' },
              ] as const).map(t => (
                <button
                  key={t.id}
                  onClick={() => setFilterType(t.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium min-h-[34px] transition-colors ${
                    filterType === t.id
                      ? 'bg-[var(--color-primary)] text-white'
                      : 'text-[var(--color-muted)] hover:bg-[var(--color-surface-subtle)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            {filtered.map(order => {
              const isSelected = selectedOrder?.id === order.id;
              const handleItemAvailability = (idx: number, availability: 'available' | 'unavailable' | 'substitute_offered') => {
    if (!selectedOrder) return;
    if (!canFulfill) {
      setToastMessage('Your account lacks the pharmacy:fulfill RBAC permission.');
      return;
    }
    const map: Record<number, 'available' | 'unavailable' | 'substitute_offered'> = {};
    selectedOrder.items.forEach((it, i) => {
      map[i] = i === idx ? availability : (it.availability || 'available');
    });
    const updated = pharmacyOrderService.updateMedicineAvailability(selectedOrder.id, map);
    if (updated) {
      setSelectedOrder({ ...updated });
      setOrders(pharmacyOrderService.getOrders());
      setToastMessage(`Availability updated (${updated.availabilityStatus?.replace(/_/g, ' ') || 'checked'}).`);
      setTimeout(() => setToastMessage(null), 3500);
    }
  };

  return (
                <div
                  key={order.id}
                  onClick={() => setSelectedOrder(order)}
                  className={`p-4 rounded-2xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--color-surface)] border-[var(--color-primary)] ring-2 ring-[var(--color-primary)]/20 shadow-sm'
                      : 'bg-[var(--color-surface)] border-[var(--color-line)] hover:border-[var(--color-primary)]/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="font-semibold text-sm text-[var(--color-ink)]">{order.patientName}</h4>
                        <span className="text-[10px] font-mono text-[var(--color-muted)]">{order.patientPhone}</span>
                      </div>
                      <p className="text-xs text-[var(--color-muted)]">
                        {order.items.length} prescribed items • ₹{order.totalAmount}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[var(--color-ink)] flex items-center gap-1">
                      {order.fulfillmentType === 'delivery' ? <Truck size={10} /> : <ShoppingBag size={10} />}
                      {(order.status || 'pending').replace(/_/g, ' ')}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-[var(--color-muted)] pt-2 border-t border-[var(--color-line)]">
                    <span>Order #{order.id}</span>
                    <span>{new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Verification & Dispatch Console (7 Cols) */}
        <div className="lg:col-span-7">
          {selectedOrder ? (
            <div className="p-6 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] space-y-5 shadow-sm">
              <div className="border-b border-[var(--color-line)] pb-4 flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                      Order #{selectedOrder.id}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[var(--color-primary-subtle)] text-[var(--color-primary)] capitalize">
                      {selectedOrder.fulfillmentType}
                    </span>
                  </div>
                  <h3 className="font-display text-xl font-semibold text-[var(--color-ink)]">
                    {selectedOrder.patientName}
                  </h3>
                  <p className="text-xs text-[var(--color-muted)]">
                    Phone: {selectedOrder.patientPhone}
                  </p>
                  {selectedOrder.prescribingDoctorName && (
                    <p className="text-xs text-[var(--color-primary)] font-medium mt-1">
                      Prescribed by {selectedOrder.prescribingDoctorName}
                      {selectedOrder.prescribingSpeciality ? ` (${selectedOrder.prescribingSpeciality})` : ''}
                      {selectedOrder.prescribingHospital ? ` • ${selectedOrder.prescribingHospital}` : ''}
                    </p>
                  )}
                </div>

                <div className="text-right">
                  <span className="text-xs text-[var(--color-muted)]">Total Billable:</span>
                  <p className="text-xl font-bold font-display text-[var(--color-primary)]">₹{selectedOrder.totalAmount}</p>
                  <span className="text-[10px] text-emerald-600 font-bold uppercase">
                    {(selectedOrder.paymentStatus || 'pending').replace(/_/g, ' ')}
                  </span>
                </div>
              </div>

              {/* Prescribed Items Table with Medicine Availability Controls */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[var(--color-ink)] flex items-center gap-1.5">
                    <Pill size={14} className="text-[var(--color-primary)]" /> Prescribed Medications & Stock Check
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[var(--color-ink)]">
                    {(selectedOrder.availabilityStatus || 'pending_check').replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="rounded-xl border border-[var(--color-line)] overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-[var(--color-surface-subtle)] border-b border-[var(--color-line)]">
                      <tr>
                        <th className="py-2.5 px-3 text-left font-semibold text-[var(--color-muted)]">Medicine</th>
                        <th className="py-2.5 px-3 text-left font-semibold text-[var(--color-muted)]">Dosage & Guidance</th>
                        <th className="py-2.5 px-3 text-center font-semibold text-[var(--color-muted)]">Qty</th>
                        <th className="py-2.5 px-3 text-center font-semibold text-[var(--color-muted)]">Availability</th>
                        <th className="py-2.5 px-3 text-right font-semibold text-[var(--color-muted)]">Price</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-line)]">
                      {selectedOrder.items.map((item, idx) => (
                        <tr key={item.medicineId || idx} className="hover:bg-[var(--color-surface-subtle)]/50">
                          <td className="py-2 px-3 font-semibold text-[var(--color-ink)]">{item.name || item.medicationName}</td>
                          <td className="py-2 px-3 text-[var(--color-muted)]">
                            <div>{item.dosage}</div>
                            {item.instructions && <div className="text-[10px] opacity-80">{item.instructions}</div>}
                          </td>
                          <td className="py-2 px-3 text-center font-mono">{item.quantity}</td>
                          <td className="py-2 px-3 text-center">
                            <select
                              value={item.availability || 'available'}
                              onChange={(e) => handleItemAvailability(idx, e.target.value as any)}
                              className="px-2 py-1 rounded-lg border border-[var(--color-line)] bg-[var(--color-bg)] text-[11px] font-medium text-[var(--color-ink)]"
                            >
                              <option value="available">Available</option>
                              <option value="unavailable">Unavailable</option>
                              <option value="substitute_offered">Substitute</option>
                            </select>
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-medium">₹{item.totalPrice || ((item.price || item.unitPrice || 0) * item.quantity)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Pharmacist Stage Progression Controls */}
              <div className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                  Fulfillment Stage:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {([
                    { id: 'accepted', label: 'Accept' },
                    { id: 'preparing', label: 'Preparing' },
                    { id: 'ready_for_collection', label: 'Ready for Collection' },
                    { id: 'fulfilled', label: 'Fulfilled' },
                  ] as const).map(stage => (
                    <button
                      key={stage.id}
                      type="button"
                      onClick={() => handleUpdateDeliveryStatus(stage.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors ${
                        selectedOrder.status === stage.id
                          ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)]'
                          : 'bg-[var(--color-surface)] text-[var(--color-ink)] border-[var(--color-line)] hover:bg-[var(--color-primary-subtle)]'
                      }`}
                    >
                      {stage.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Delivery or Pickup Specific Action Panels */}
              {(selectedOrder.fulfillmentType === 'pickup' || selectedOrder.fulfillmentType === 'in_hospital_collection' || selectedOrder.fulfillmentType === 'pharmacy_pickup') ? (
                <div className="p-4 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-[var(--color-primary)]">
                    <KeyRound size={15} /> Counter Pickup Security Check (OTP)
                  </div>
                  <p className="text-xs text-[var(--color-muted)]">
                    Ask patient for their 6-digit confirmation code shown on their Olmera health dashboard to dispense.
                  </p>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      maxLength={6}
                      value={otpInput}
                      onChange={e => setOtpInput(e.target.value)}
                      placeholder="Enter 6-digit OTP"
                      className="p-3 text-center tracking-widest font-mono text-sm font-bold rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-[var(--color-ink)] w-48 focus:outline-none focus:border-[var(--color-primary)]"
                    />
                    <button
                      type="button"
                      onClick={handleVerifyPickupOtp}
                      disabled={otpInput.length < 6}
                      className="px-5 py-3 rounded-xl bg-[var(--color-primary)] text-white text-xs font-bold uppercase tracking-wider min-h-[44px] hover:opacity-95 disabled:opacity-50 transition-all flex items-center gap-1.5"
                    >
                      <ShieldCheck size={15} /> Verify & Dispense
                    </button>
                  </div>

                  {otpError && (
                    <p className="text-xs text-rose-600 font-medium flex items-center gap-1">
                      <AlertCircle size={13} /> {otpError}
                    </p>
                  )}
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-[var(--color-primary)]">
                    <Truck size={15} /> Home Delivery Courier Dispatch
                  </div>
                  <div className="text-xs text-[var(--color-muted)] flex items-start gap-1.5">
                    <MapPin size={14} className="text-[var(--color-accent)] shrink-0 mt-0.5" />
                    <span>
                      {typeof selectedOrder.deliveryAddress === 'string'
                        ? selectedOrder.deliveryAddress || 'Patient Address on file'
                        : selectedOrder.deliveryAddress && typeof selectedOrder.deliveryAddress === 'object'
                          ? [
                              selectedOrder.deliveryAddress.street,
                              selectedOrder.deliveryAddress.landmark,
                              selectedOrder.deliveryAddress.city,
                              selectedOrder.deliveryAddress.postalCode,
                            ]
                              .filter(Boolean)
                              .join(', ') || 'Patient Address on file'
                          : 'Patient Address on file'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <input
                      type="text"
                      value={courierName}
                      onChange={e => setCourierName(e.target.value)}
                      placeholder="Courier Partner"
                      className="p-2.5 text-xs rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-[var(--color-ink)]"
                    />
                    <input
                      type="text"
                      value={trackingNumber}
                      onChange={e => setTrackingNumber(e.target.value)}
                      placeholder="Tracking Number"
                      className="p-2.5 text-xs rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-[var(--color-ink)]"
                    />
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleUpdateDeliveryStatus('verified_by_pharmacist')}
                      className="py-2 px-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-semibold hover:bg-[var(--color-primary-subtle)] min-h-[40px] transition-all"
                    >
                      Verify Rx
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateDeliveryStatus('packed')}
                      className="py-2 px-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-semibold hover:bg-[var(--color-primary-subtle)] min-h-[40px] transition-all"
                    >
                      Mark Packed
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateDeliveryStatus('out_for_delivery')}
                      className="flex-1 py-2.5 px-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-semibold hover:bg-[var(--color-primary-subtle)] min-h-[40px] transition-all"
                    >
                      Out for Delivery
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateDeliveryStatus('delivered')}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-[var(--color-primary)] text-white text-xs font-bold uppercase tracking-wider hover:opacity-95 min-h-[40px] transition-all"
                    >
                      Confirm Delivered
                    </button>
                  </div>
                </div>
              )}

              {/* Pharmacy Documents & Dispensing Records */}
              <div className="p-4 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--color-ink)] flex items-center gap-1.5">
                    <FileText size={14} className="text-[var(--color-primary)]" /> Pharmacy Documents & Dispensing Records
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value as PharmacyDocument['docType'])}
                    className="p-2.5 text-xs rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-[var(--color-ink)]"
                  >
                    <option value="invoice">Tax Invoice / Receipt</option>
                    <option value="dispensing_label">Dispensing Label</option>
                    <option value="counseling_sheet">Patient Counseling Sheet</option>
                    <option value="other">Other Pharmacy Record</option>
                  </select>
                  <input
                    type="text"
                    value={docTitle}
                    onChange={(e) => setDocTitle(e.target.value)}
                    placeholder="Document Title (optional)"
                    className="p-2.5 text-xs rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-[var(--color-ink)]"
                  />
                </div>

                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                  <input
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                    onChange={(e) => setDocFile(e.target.files?.[0] || null)}
                    className="flex-1 text-xs text-[var(--color-muted)] file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-[var(--color-line)] file:bg-[var(--color-surface)] file:text-xs file:font-semibold file:text-[var(--color-ink)]"
                  />
                  <button
                    type="button"
                    onClick={handleUploadPharmacyDoc}
                    disabled={!docFile || isUploadingDoc}
                    className="px-4 py-2.5 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold min-h-[40px] disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                  >
                    <UploadCloud size={14} /> {isUploadingDoc ? 'Uploading...' : 'Attach Record'}
                  </button>
                </div>

                {selectedOrder.documents && selectedOrder.documents.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-[var(--color-line)]">
                    {selectedOrder.documents.map((docItem) => (
                      <div
                        key={docItem.id}
                        className="flex items-center justify-between p-2 rounded-lg bg-[var(--color-surface)] border border-[var(--color-line)] text-xs"
                      >
                        <div>
                          <span className="font-semibold text-[var(--color-ink)]">{docItem.title}</span>
                          <span className="ml-2 text-[10px] uppercase text-[var(--color-muted)]">
                            {docItem.docType.replace(/_/g, ' ')}
                          </span>
                        </div>
                        {docItem.fileUrl && (
                          <a
                            href={docItem.fileUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--color-primary)] hover:underline"
                          >
                            Open <ExternalLink size={11} />
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Immutable Fulfillment History */}
              {selectedOrder.fulfillmentHistory && selectedOrder.fulfillmentHistory.length > 0 && (
                <div className="pt-4 border-t border-[var(--color-line)] space-y-2">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-muted)]">
                    Fulfillment Audit History
                  </h4>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {selectedOrder.fulfillmentHistory.map((entry, idx) => (
                      <div
                        key={`${entry.timestamp}-${idx}`}
                        className="flex items-start justify-between gap-2 text-[11px] p-2 rounded-lg bg-[var(--color-surface-subtle)] border border-[var(--color-line)]"
                      >
                        <div>
                          <span className="font-semibold capitalize text-[var(--color-ink)]">
                            {entry.status.replace(/_/g, ' ')}
                          </span>
                          {entry.note && <span className="text-[var(--color-muted)]"> — {entry.note}</span>}
                        </div>
                        <span className="text-[10px] font-mono text-[var(--color-muted)] shrink-0">
                          {new Date(entry.timestamp).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="p-8 text-center rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-muted)] text-xs">
              Select an order from the list to inspect prescription lines and fulfill medication delivery.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
