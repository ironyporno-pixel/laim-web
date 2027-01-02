/**
 * /api/admin/shop-qna — /api/ops/shop/qna 와 같은 처리 (관리자 전용 · 2027-01-02 · 5차)
 *  · 기존 자재 주문 관리자 API(/api/admin/shop-orders …)와 같은 경로 모양으로 부를 수 있게 re-export 한다.
 */
export { onRequestGet, onRequestPost } from '../ops/shop/qna';
