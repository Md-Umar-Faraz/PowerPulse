"""API v1 router aggregation."""

from fastapi import APIRouter

from app.api.v1 import admin, auth, consumption, forecast, models


api_v1_router = APIRouter()
api_v1_router.include_router(auth.router)
api_v1_router.include_router(admin.router)
api_v1_router.include_router(consumption.router)
api_v1_router.include_router(forecast.router)
api_v1_router.include_router(models.router)
