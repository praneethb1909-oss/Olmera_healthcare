/**
 * Olmera Healthcare - Pharmacy Order Fulfillment Service
 * Handles prescription medicine ordering, home delivery tracking, and network pharmacy counter pickup.
 */

import { generateSixDigitOtp } from '../auth/otpService';
import { generateRandomHex } from '../security/securityControls';
import { masterAdminService, MasterDoctorRecord, SpecialityCount } from '../admin/masterAdminService';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import { collection, doc, getDocs, onSnapshot, orderBy, query, setDoc, updateDoc } from 'firebase/firestore';
import { notificationService } from '../notifications/notificationService';

export type FulfillmentType = 'home_delivery' | 'pharmacy_pickup' | 'in_hospital_collection';

export type OrderStatus =
  | 'pending'
  | 'accepted'
  | 'preparing'
  | 'ready_for_collection'
  | 'fulfilled'
  | 'order_placed'
  | 'verified_by_pharmacist'
  | 'packed'
  | 'out_for_delivery'
  | 'delivered'
  | 'ready_for_pickup'
  | 'collected'
  | 'cancelled';

export interface OrderItem {
  medicationName: string;
  name?: string;
  medicineId?: string;
  dosage: string;
  frequency?: string;
  duration?: string;
  instructions?: string;
  quantity: number;
  unitPrice: number;
  price?: number;
  totalPrice: number;
  availability?: 'available' | 'unavailable' | 'substitute_offered';
}

export interface PharmacyFulfillmentHistoryEntry {
  timestamp: string;
  status: string;
  actorRole?: string;
  actorName?: string;
  note?: string;
}

export interface PharmacyDocument {
  id: string;
  title: string;
  fileName: string;
  fileUrl: string;
  docType: 'invoice' | 'dispensing_label' | 'counseling_sheet' | 'other';
  uploadedAt: string;
  uploadedBy?: string;
}

export interface PharmacyOrder {
  id: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  prescriptionId?: string;
  prescriptionDetails?: string;
  fulfillmentType: FulfillmentType | string;
  status: OrderStatus | string;
  items: OrderItem[];
  subtotal: number;
  deliveryFee: number;
  tax: number;
  totalAmount: number;
  pickupOtp?: string;
  createdAt: string;
  updatedAt: string;

  // Home Delivery specifics
  deliveryAddress?: any;
  courierTracking?: {
    carrierName: string;
    trackingId: string;
    estimatedDeliveryTime?: string;
  };

  // Prescribing doctor synchronized from Master Portal
  prescribingDoctorId?: string;
  prescribingDoctorName?: string;
  prescribingHospital?: string;
  prescribingSpeciality?: string;

  // Pickup specifics
  pickupPharmacy?: {
    pharmacyId: string;
    pharmacyName: string;
    address: string;
    pickupOtp: string;
  };

  // Pharmacist uploaded documents (invoices, dispensing labels, counseling sheets)
  documents?: PharmacyDocument[];

  // Medicine availability & immutable fulfillment audit trail
  availabilityStatus?: 'pending_check' | 'available' | 'partially_available' | 'unavailable';
  availabilityNote?: string;
  paymentStatus?: 'pending' | 'paid' | 'pay_at_hospital';
  fulfillmentHistory?: PharmacyFulfillmentHistoryEntry[];
}

export interface NetworkPharmacy {
  id: string;
  name: string;
  address: string;
  phone: string;
  hours: string;
}

export function getMasterNetworkPharmacies(): NetworkPharmacy[] {
  return masterAdminService
    .getHospitals()
    .filter((h) => h.status === 'operational')
    .map((h) => ({
      id: `pharma-${h.id}`,
      name: `${h.name} Pharmacy`,
      address: `Ground Floor, ${h.name} (${h.city})`,
      phone: h.contactEmail,
      hours: '24 Hours Open',
    }));
}

export const NETWORK_PHARMACIES: NetworkPharmacy[] = getMasterNetworkPharmacies();

const STORAGE_KEY = 'olmera_pharmacy_orders';
const orderListeners = new Set<() => void>();

function notifyOrderListeners(): void {
  orderListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  });
}

export class PharmacyOrderService {
  subscribeOrders(listener: () => void): () => void {
    orderListeners.add(listener);
    if (isFirebaseConfigured) {
      try {
        const q = query(collection(db, 'pharmacy_orders'), orderBy('createdAt', 'desc'));
        const unsub = onSnapshot(
          q,
          (snap) => {
            const remote = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as PharmacyOrder));
            if (remote.length > 0) {
              this.saveStore(remote, false);
              listener();
            }
          },
          () => {
            // ignore offline/permission snapshot errors
          }
        );
        return () => {
          orderListeners.delete(listener);
          unsub();
        };
      } catch {
        // fallback to local listeners
      }
    }
    return () => {
      orderListeners.delete(listener);
    };
  }

  async fetchOrdersFromFirestore(): Promise<PharmacyOrder[]> {
    if (!isFirebaseConfigured) return this.getStore();
    try {
      const q = query(collection(db, 'pharmacy_orders'), orderBy('createdAt', 'desc'));
      const snap = await getDocs(q);
      const remote = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as PharmacyOrder));
      if (remote.length > 0) {
        this.saveStore(remote, false);
        return remote;
      }
    } catch (e) {
      console.warn('Firestore pharmacy_orders read fallback:', e);
    }
    return this.getStore();
  }

  private getStore(): PharmacyOrder[] {
    try {
      const data = localStorage.getItem(STORAGE_KEY);
      if (data) return JSON.parse(data);
    } catch (e) {
      console.warn('Failed to parse orders store', e);
    }

    // Default sample orders
    return [
      {
        id: 'ord-89421',
        patientId: 'demo-patient-uid',
        patientName: 'Demo Patient',
        patientPhone: '+91 98765 43210',
        fulfillmentType: 'home_delivery',
        status: 'out_for_delivery',
        items: [
          { medicationName: 'Telmisartan 40mg', dosage: '1 tablet daily', quantity: 30, unitPrice: 8, totalPrice: 240 },
          { medicationName: 'Metformin 500mg SR', dosage: '1 tablet twice daily', quantity: 60, unitPrice: 3.5, totalPrice: 210 }
        ],
        subtotal: 450,
        deliveryFee: 40,
        tax: 22.5,
        totalAmount: 512.5,
        createdAt: new Date(Date.now() - 4 * 3600000).toISOString(),
        updatedAt: new Date(Date.now() - 30 * 60000).toISOString(),
        deliveryAddress: {
          street: 'Plot 42, Sunrise Colony',
          city: 'Primary Zone',
          postalCode: '500001',
          landmark: 'Near Main Gate'
        },
        courierTracking: {
          carrierName: 'Olmera Health Fleet Delivery',
          trackingId: 'OLM-DEL-89421',
          estimatedDeliveryTime: 'Today by 5:30 PM'
        }
      }
    ];
  }

  private saveStore(orders: PharmacyOrder[], notify = true): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(orders));
      }
      if (notify) notifyOrderListeners();
    } catch (e) {
      console.error('Failed to save pharmacy orders', e);
    }
  }

  getNetworkPharmacies(): NetworkPharmacy[] {
    return getMasterNetworkPharmacies();
  }

  getPrescribingDoctors(): MasterDoctorRecord[] {
    return masterAdminService.getActiveDoctors();
  }

  getMasterSpecialities(): SpecialityCount[] {
    return masterAdminService.getSpecialityCounts();
  }

  subscribeToMasterUpdates(listener: () => void): () => void {
    return masterAdminService.subscribe(listener);
  }

  getOrdersForPatient(patientId: string): PharmacyOrder[] {
    return this.getStore().filter(o => o.patientId === patientId);
  }

  getAllOrders(): PharmacyOrder[] {
    return this.getStore();
  }

  getOrders(): PharmacyOrder[] {
    return this.getStore();
  }

  getOrderById(orderId: string): PharmacyOrder | null {
    return this.getStore().find(o => o.id === orderId) || null;
  }

  createOrder(params: {
    patientId: string;
    patientName: string;
    patientPhone: string;
    prescriptionId?: string;
    prescribingDoctorId?: string;
    prescribingDoctorName?: string;
    fulfillmentType: FulfillmentType | string;
    initialStatus?: OrderStatus | string;
    paymentStatus?: 'pending' | 'paid' | 'pay_at_hospital';
    items: any[];
    deliveryAddress?: any;
    pickupPharmacyId?: string;
  }): PharmacyOrder {
    const isInHospital = params.fulfillmentType === 'in_hospital_collection';
    const isPickup = params.fulfillmentType === 'pickup' || params.fulfillmentType === 'pharmacy_pickup' || isInHospital;
    const isDelivery = params.fulfillmentType === 'delivery' || params.fulfillmentType === 'home_delivery';

    const normalizedItems: OrderItem[] = params.items.map(it => ({
      medicationName: it.medicationName || it.name || 'Prescribed Medicine',
      dosage: it.dosage || '1 tablet daily',
      ...(it.frequency ? { frequency: it.frequency } : {}),
      ...(it.duration ? { duration: it.duration } : {}),
      ...(it.instructions ? { instructions: it.instructions } : {}),
      quantity: it.quantity || 1,
      unitPrice: it.unitPrice || it.price || 50,
      totalPrice: it.totalPrice || (it.price ? it.price * (it.quantity || 1) : (it.unitPrice || 50) * (it.quantity || 1)),
      availability: it.availability || 'available',
    }));

    const subtotal = normalizedItems.reduce((sum, item) => sum + item.totalPrice, 0);
    const deliveryFee = isDelivery ? 50 : 0;
    const tax = Math.round(subtotal * 0.05 * 100) / 100;
    const totalAmount = subtotal + deliveryFee + tax;

    const orders = this.getStore();
    const orderId = `ord-${generateRandomHex(4)}`;
    const sixDigitOtp = generateSixDigitOtp();

    const networkPharmacies = this.getNetworkPharmacies();
    let pickupPharmacy: PharmacyOrder['pickupPharmacy'];
    if (isPickup) {
      const match = networkPharmacies.find(p => p.id === params.pickupPharmacyId) || networkPharmacies[0];
      if (match) {
        pickupPharmacy = {
          pharmacyId: match.id,
          pharmacyName: match.name,
          address: match.address,
          pickupOtp: sixDigitOtp
        };
      }
    }

    const activeDoctors = this.getPrescribingDoctors();
    const prescribingDoc = params.prescribingDoctorId
      ? activeDoctors.find(d => d.id === params.prescribingDoctorId)
      : activeDoctors[0];

    const now = new Date().toISOString();
    const initialStatus = params.initialStatus
      ? params.initialStatus
      : isInHospital
        ? 'pending'
        : isPickup
          ? 'ready_for_pickup'
          : 'order_placed';

    const newOrder: PharmacyOrder = {
      id: orderId,
      patientId: params.patientId,
      patientName: params.patientName,
      patientPhone: params.patientPhone,
      prescriptionId: params.prescriptionId,
      prescribingDoctorId: params.prescribingDoctorId || prescribingDoc?.id,
      prescribingDoctorName: params.prescribingDoctorName || prescribingDoc?.fullName,
      prescribingHospital: prescribingDoc?.hospitalName,
      prescribingSpeciality: prescribingDoc?.specialization,
      fulfillmentType: isInHospital ? 'in_hospital_collection' : isPickup ? 'pickup' : 'delivery',
      status: initialStatus,
      items: normalizedItems,
      subtotal,
      deliveryFee,
      tax,
      totalAmount,
      pickupOtp: isPickup ? sixDigitOtp : undefined,
      createdAt: now,
      updatedAt: now,
      deliveryAddress: params.deliveryAddress,
      courierTracking: isDelivery ? {
        carrierName: 'Olmera Express Health Courier',
        trackingId: `OLM-TRK-${orderId}`,
        estimatedDeliveryTime: 'Estimated tomorrow by 11:00 AM'
      } : undefined,
      pickupPharmacy,
      availabilityStatus: 'pending_check',
      paymentStatus: params.paymentStatus || (isInHospital ? 'pay_at_hospital' : 'pending'),
      fulfillmentHistory: [
        {
          timestamp: now,
          status: initialStatus,
          actorRole: params.prescribingDoctorId ? 'doctor' : 'patient',
          actorName: params.prescribingDoctorName || params.patientName,
          note: `Prescription routed for ${isInHospital ? 'in-hospital pharmacy collection' : isPickup ? 'pharmacy pickup' : 'home delivery'}.`,
        },
      ],
    };

    orders.unshift(newOrder);
    this.saveStore(orders);

    notificationService.publish({
      event: 'prescription_submitted',
      type: 'pharmacy',
      title: 'New Prescription Received by Pharmacy',
      description: `Order ${newOrder.id} (${normalizedItems.length} item${normalizedItems.length === 1 ? '' : 's'}) queued for pharmacy availability check & preparation.`,
      recipientRole: 'pharmacist',
      referenceId: newOrder.id,
      referenceType: 'pharmacy_order',
      channels: { inDashboard: true, push: true },
    });

    if (params.patientId) {
      notificationService.publish({
        event: 'prescription_submitted',
        type: 'pharmacy',
        title: 'Prescription Sent to Pharmacy',
        description: `Your prescription order (${newOrder.id}) has been routed to pharmacy staff for preparation.`,
        recipientId: params.patientId,
        recipientRole: 'patient',
        referenceId: newOrder.id,
        referenceType: 'pharmacy_order',
      });
    }

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'pharmacy_orders', newOrder.id), newOrder, { merge: true }).catch((e) =>
        console.warn('Firestore pharmacy_orders create warning:', e)
      );
    }

    return newOrder;
  }

  updateMedicineAvailability(
    orderId: string,
    itemAvailability: Record<number, 'available' | 'unavailable' | 'substitute_offered'>,
    availabilityNote?: string
  ): PharmacyOrder | null {
    const orders = this.getStore();
    const order = orders.find(o => o.id === orderId);
    if (!order) return null;

    const now = new Date().toISOString();
    order.items = order.items.map((item, idx) => ({
      ...item,
      availability: itemAvailability[idx] || item.availability || 'available',
    }));

    const unavailableCount = order.items.filter(i => i.availability === 'unavailable').length;
    const availabilityStatus: PharmacyOrder['availabilityStatus'] =
      unavailableCount === 0
        ? 'available'
        : unavailableCount === order.items.length
          ? 'unavailable'
          : 'partially_available';

    order.availabilityStatus = availabilityStatus;
    if (availabilityNote !== undefined) order.availabilityNote = availabilityNote;
    order.updatedAt = now;
    order.fulfillmentHistory = [
      ...(order.fulfillmentHistory || []),
      {
        timestamp: now,
        status: `availability_${availabilityStatus}`,
        actorRole: 'pharmacist',
        actorName: 'Pharmacy Staff',
        note: availabilityNote || `Medicine availability updated: ${availabilityStatus.replace(/_/g, ' ')}.`,
      },
    ];
    this.saveStore(orders);

    if (availabilityStatus === 'unavailable' || availabilityStatus === 'partially_available') {
      if (order.prescribingDoctorId) {
        notificationService.publish({
          event: 'pharmacy_medicine_unavailable',
          type: 'alert',
          title: 'Pharmacy Stock Alert on Prescription',
          description: `Order ${order.id} has items marked ${availabilityStatus.replace(/_/g, ' ')}. Pharmacist review note attached.`,
          recipientId: order.prescribingDoctorId,
          recipientRole: 'doctor',
          referenceId: order.id,
          referenceType: 'pharmacy_order',
        });
      }
      if (order.patientId) {
        notificationService.publish({
          event: 'pharmacy_medicine_unavailable',
          type: 'alert',
          title: 'Pharmacy Availability Update',
          description: `One or more items in order ${order.id} are currently ${availabilityStatus.replace(/_/g, ' ')}.`,
          recipientId: order.patientId,
          recipientRole: 'patient',
          referenceId: order.id,
          referenceType: 'pharmacy_order',
        });
      }
    }

    if (isFirebaseConfigured) {
      updateDoc(doc(db, 'pharmacy_orders', order.id), {
        items: order.items,
        availabilityStatus: order.availabilityStatus,
        ...(order.availabilityNote ? { availabilityNote: order.availabilityNote } : {}),
        fulfillmentHistory: order.fulfillmentHistory,
        updatedAt: now,
      }).catch(() => { });
    }

    return order;
  }

  verifyPickupOtp(orderId: string, enteredOtp: string): boolean {
    const orders = this.getStore();
    const order = orders.find(o => o.id === orderId);
    if (!order) return false;

    const actualOtp = order.pickupOtp || order.pickupPharmacy?.pickupOtp;
    if (actualOtp && actualOtp.trim() === enteredOtp.trim()) {
      const now = new Date().toISOString();
      order.status = 'fulfilled';
      order.paymentStatus = 'paid';
      order.updatedAt = now;
      order.fulfillmentHistory = [
        ...(order.fulfillmentHistory || []),
        {
          timestamp: now,
          status: 'fulfilled',
          actorRole: 'pharmacist',
          actorName: 'Pharmacy Staff',
          note: 'Pickup OTP verified and order dispensed to patient.',
        },
      ];
      this.saveStore(orders);
      if (order.patientId) {
        notificationService.publish({
          event: 'pharmacy_order_fulfilled',
          type: 'pharmacy',
          title: 'Pharmacy Order Fulfilled',
          description: `Your pharmacy order (${order.id}) has been verified and dispensed.`,
          recipientId: order.patientId,
          recipientRole: 'patient',
          referenceId: order.id,
          referenceType: 'pharmacy_order',
        });
      }
      if (isFirebaseConfigured) {
        updateDoc(doc(db, 'pharmacy_orders', order.id), {
          status: order.status,
          paymentStatus: order.paymentStatus,
          fulfillmentHistory: order.fulfillmentHistory,
          updatedAt: order.updatedAt,
        }).catch((e) => console.warn('Firestore pharmacy_orders OTP update warning:', e));
      }
      return true;
    }
    return false;
  }

  updateOrderStatus(orderId: string, status: OrderStatus | string, extraMeta?: { courierPartner?: string; trackingId?: string; note?: string }): PharmacyOrder | null {
    const orders = this.getStore();
    const order = orders.find(o => o.id === orderId);
    if (!order) return null;

    const now = new Date().toISOString();
    order.status = status;
    order.updatedAt = now;

    if (extraMeta) {
      order.courierTracking = {
        carrierName: extraMeta.courierPartner || order.courierTracking?.carrierName || 'Express Courier',
        trackingId: extraMeta.trackingId || order.courierTracking?.trackingId || `TRK-${Date.now()}`
      };
    }

    order.fulfillmentHistory = [
      ...(order.fulfillmentHistory || []),
      {
        timestamp: now,
        status,
        actorRole: 'pharmacist',
        actorName: 'Pharmacy Staff',
        note: extraMeta?.note || `Order status updated to ${status.replace(/_/g, ' ')}.`,
      },
    ];

    this.saveStore(orders);

    if (order.patientId) {
      if (status === 'ready_for_collection' || status === 'ready_for_pickup') {
        notificationService.publish({
          event: 'pharmacy_ready_for_collection',
          type: 'pharmacy',
          title: 'Medicines Ready for Collection',
          description: `Your pharmacy order (${order.id}) is packed and ready for collection.`,
          recipientId: order.patientId,
          recipientRole: 'patient',
          referenceId: order.id,
          referenceType: 'pharmacy_order',
          channels: { inDashboard: true, sms: true, push: true },
        });
      } else if (status === 'out_for_delivery') {
        notificationService.publish({
          event: 'pharmacy_order_dispatched',
          type: 'pharmacy',
          title: 'Medicine Order Dispatched',
          description: `Your home delivery order (${order.id}) is out for delivery.`,
          recipientId: order.patientId,
          recipientRole: 'patient',
          referenceId: order.id,
          referenceType: 'pharmacy_order',
          channels: { inDashboard: true, sms: true, push: true },
        });
      } else if (status === 'fulfilled' || status === 'delivered') {
        notificationService.publish({
          event: 'pharmacy_order_fulfilled',
          type: 'pharmacy',
          title: 'Pharmacy Order Fulfilled',
          description: `Your pharmacy order (${order.id}) has been fulfilled.`,
          recipientId: order.patientId,
          recipientRole: 'patient',
          referenceId: order.id,
          referenceType: 'pharmacy_order',
          channels: { inDashboard: true, email: true },
        });
      }
    }

    if (isFirebaseConfigured) {
      updateDoc(doc(db, 'pharmacy_orders', order.id), {
        status: order.status,
        fulfillmentHistory: order.fulfillmentHistory,
        updatedAt: order.updatedAt,
        ...(order.courierTracking ? { courierTracking: order.courierTracking } : {}),
      }).catch((e) => console.warn('Firestore pharmacy_orders status update warning:', e));
    }
    return order;
  }

  attachOrderDocument(
    orderId: string,
    docInput: Omit<PharmacyDocument, 'id' | 'uploadedAt'>
  ): PharmacyOrder | null {
    const orders = this.getStore();
    const order = orders.find(o => o.id === orderId);
    if (!order) return null;

    const now = new Date().toISOString();
    const newDoc: PharmacyDocument = {
      ...docInput,
      id: `phdoc-${Date.now().toString(36)}`,
      uploadedAt: now,
    };

    order.documents = [newDoc, ...(order.documents || [])];
    order.updatedAt = now;
    this.saveStore(orders);

    if (isFirebaseConfigured) {
      updateDoc(doc(db, 'pharmacy_orders', order.id), {
        documents: order.documents,
        updatedAt: now,
      }).catch((e) => console.warn('Firestore pharmacy_orders document attach warning:', e));
    }

    return order;
  }
}

export const pharmacyOrderService = new PharmacyOrderService();
